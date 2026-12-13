// Allowlisted channel listing and channel reference resolution (TOOL_DESIGN 7.1).
import { CHANNEL_NOT_ALLOWED_HINT, isChannelId, normalizeName } from "../domain/allowlist.js";
import type { Allowlist } from "../domain/types.js";
import { AppError } from "../errors.js";
import { echo, type ServiceContext } from "./context.js";

export interface AllowedChannel {
  name: string;
  id: string;
  type: string;
  category: string | null;
}

export interface AllowedChannelList {
  channels: AllowedChannel[];
  notVisible: number;
}

/**
 * Allowlisted channels the bot can currently view. Names and types come from a fresh snapshot.
 * Pass the allowlist already loaded by the caller to avoid a second read of the file.
 */
export async function listAllowedChannels(ctx: ServiceContext, loaded?: Allowlist): Promise<AllowedChannelList> {
  const allowlist = loaded ?? (await ctx.store.load()).allowlist;
  const snapshot = await ctx.port.listChannels(ctx.guildId);
  const visible = new Map(snapshot.filter((c) => c.botCanView).map((c) => [c.id, c]));
  const channels: AllowedChannel[] = [];
  for (const entry of allowlist.channels) {
    const live = visible.get(entry.id);
    if (live) {
      channels.push({ name: live.name, id: live.id, type: live.type, category: live.parentName });
    }
  }
  return { channels, notVisible: allowlist.channels.length - channels.length };
}

export interface ResolvedChannel {
  id: string;
  name: string;
}

/**
 * Resolves a read reference (id or name) against the allowlist only. Names are matched against
 * allowlisted channels in a fresh snapshot, so non-allowlisted channels are never confirmed by name.
 * `allowed` supplies that snapshot; a caller resolving several names passes one memoized function.
 */
export async function resolveChannelRef(
  ctx: ServiceContext,
  allowlist: Allowlist,
  ref: string,
  allowed: () => Promise<AllowedChannelList> = () => listAllowedChannels(ctx, allowlist),
): Promise<ResolvedChannel> {
  const trimmed = ref.trim();
  if (isChannelId(trimmed)) {
    const entry = allowlist.channels.find((e) => e.id === trimmed);
    if (!entry) {
      throw new AppError(
        "CHANNEL_NOT_ALLOWED",
        `Channel ${trimmed} does not match an allowed channel. ${CHANNEL_NOT_ALLOWED_HINT}`,
      );
    }
    return { id: entry.id, name: entry.name };
  }

  const wanted = normalizeName(trimmed);
  const listing = await allowed();
  const matches = listing.channels.filter((c) => normalizeName(c.name) === wanted);
  const [only] = matches;
  if (only === undefined) {
    throw new AppError(
      "CHANNEL_NOT_ALLOWED",
      `${echo(trimmed)} does not match an allowed channel. ${CHANNEL_NOT_ALLOWED_HINT}`,
    );
  }
  if (matches.length > 1) {
    const candidates = matches
      .map((c) => `${echo(c.name)} (id ${c.id}, category ${c.category ? echo(c.category) : "none"})`)
      .join(", ");
    throw new AppError(
      "CHANNEL_AMBIGUOUS",
      `${echo(trimmed)} matches ${matches.length} allowed channels: ${candidates}. Retry with one id.`,
    );
  }
  return { id: only.id, name: only.name };
}
