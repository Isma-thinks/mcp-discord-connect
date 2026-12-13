// Allowlist file store. Reads and validates the file; writes atomically (temp file, flush, rename).
// It writes only the allowlist file (ARCHITECTURE rule 25).
import { createHash, randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ABSENT_REVISION, type AllowlistStore, type LoadedAllowlist } from "../domain/ports.js";
import { ALLOWLIST_CAP, CHANNEL_ID_PATTERN } from "../domain/allowlist.js";
import { ENTRY_SOURCES, ENTRY_TYPES, VISIBILITIES, type Allowlist, type AllowlistEntry } from "../domain/types.js";
import { AppError, configInvalid } from "../errors.js";

const entrySchema = z.strictObject({
  id: z.string().regex(CHANNEL_ID_PATTERN),
  name: z.string().min(1).max(100),
  type: z.enum(ENTRY_TYPES),
  visibility: z.enum(VISIBILITIES),
  source: z.enum(ENTRY_SOURCES),
  added_at: z.iso.datetime(),
});

const fileSchema = z
  .strictObject({
    version: z.literal(1),
    guild_id: z.string().regex(CHANNEL_ID_PATTERN),
    channels: z.array(entrySchema).max(ALLOWLIST_CAP),
  })
  .refine((file) => new Set(file.channels.map((c) => c.id)).size === file.channels.length, {
    message: "duplicate channel ids",
  });

type FileData = z.infer<typeof fileSchema>;

function corrupt(cause?: unknown): AppError {
  return configInvalid("The allowlist file is not valid. Fix or move it; the server will not overwrite it.", cause);
}

function fromFile(file: FileData): Allowlist {
  return {
    guildId: file.guild_id,
    channels: file.channels.map((c) => ({
      id: c.id,
      name: c.name,
      type: c.type,
      visibility: c.visibility,
      source: c.source,
      addedAt: c.added_at,
    })),
  };
}

function toFile(allowlist: Allowlist): FileData {
  return {
    version: 1,
    guild_id: allowlist.guildId,
    channels: allowlist.channels.map((c: AllowlistEntry) => ({
      id: c.id,
      name: c.name,
      type: c.type,
      visibility: c.visibility,
      source: c.source,
      added_at: c.addedAt,
    })),
  };
}

function revisionOf(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function readText(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw configInvalid("The allowlist file could not be read. Check its permissions.", err);
  }
}

/** Throws CONFIG_INVALID for unparseable or invalid content, or for a file that belongs to another guild. */
function parseFile(text: string, guildId: string): Allowlist {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw corrupt(err);
  }
  const parsed = fileSchema.safeParse(raw);
  if (!parsed.success) throw corrupt(parsed.error);
  if (parsed.data.guild_id !== guildId) {
    throw configInvalid("The allowlist file belongs to another guild. Use a separate allowlist file for each guild.");
  }
  return fromFile(parsed.data);
}

export function createAllowlistFileStore(filePath: string, guildId: string): AllowlistStore {
  // In-process serialization: commits run one at a time, so the revision check and the rename are one step.
  // Cross-process races are not handled in v0.1 (ARCHITECTURE section 5, single server process per owner).
  let queue: Promise<void> = Promise.resolve();

  const commitLocked = async (next: Allowlist, expectedRevision: string): Promise<void> => {
    // Re-read and compare inside the lock; the revision seen by the caller may be stale.
    const current = await readText(filePath);
    if (current !== null) {
      parseFile(current, guildId); // refuse to overwrite a file we cannot parse
    }
    const currentRevision = current === null ? ABSENT_REVISION : revisionOf(current);
    if (currentRevision !== expectedRevision) {
      throw new AppError("PROPOSAL_INVALID", "The allowlist changed after this proposal was made. Nothing was changed.");
    }

    // Validate the whole file schema before touching the disk.
    const file = toFile(next);
    if (!fileSchema.safeParse(file).success) {
      throw new AppError(
        "ALLOWLIST_WRITE_FAILED",
        "The allowlist file could not be saved because the new content is invalid. Nothing was changed.",
      );
    }

    const body = `${JSON.stringify(file, null, 2)}\n`;
    const dir = path.dirname(filePath);
    const tmp = path.join(dir, `.${path.basename(filePath)}.${randomBytes(6).toString("hex")}.tmp`);
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const handle = await open(tmp, "wx", 0o600);
      try {
        await handle.writeFile(body, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(tmp, filePath);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw new AppError(
        "ALLOWLIST_WRITE_FAILED",
        "The allowlist file could not be saved. Nothing was changed. The owner should check the file's folder permissions.",
        { cause: err },
      );
    }
  };

  return {
    async load(): Promise<LoadedAllowlist> {
      const text = await readText(filePath);
      if (text === null) {
        return { allowlist: { guildId, channels: [] }, revision: ABSENT_REVISION };
      }
      return { allowlist: parseFile(text, guildId), revision: revisionOf(text) };
    },

    commit(next: Allowlist, expectedRevision: string): Promise<void> {
      const run = queue.then(() => commitLocked(next, expectedRevision));
      queue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };
}
