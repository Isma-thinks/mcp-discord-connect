import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import type * as FsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fsp from "node:fs/promises";
import { ABSENT_REVISION } from "../../../src/domain/ports.js";
import { AppError, type ErrorCode } from "../../../src/errors.js";
import { createAllowlistFileStore } from "../../../src/store/allowlist-file.js";
import { CH_ANNOUNCE, CH_SUPPORT, GUILD_ID, NOW_ISO, allowlistOf, entry } from "../../fakes/fixtures.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "mdc-store-"));
  file = path.join(dir, "nested", "allowlist.json");
});

afterEach(async () => {
  vi.mocked(fsp.rename).mockClear();
  await rm(dir, { recursive: true, force: true });
});

async function codeOf(promise: Promise<unknown>): Promise<ErrorCode | "NO_ERROR"> {
  try {
    await promise;
    return "NO_ERROR";
  } catch (err) {
    return err instanceof AppError ? err.code : "NO_ERROR";
  }
}

describe("allowlist file store", () => {
  it("reports an empty allowlist and the absent revision when no file exists", async () => {
    const store = createAllowlistFileStore(file, GUILD_ID);
    const loaded = await store.load();
    expect(loaded).toEqual({ allowlist: { guildId: GUILD_ID, channels: [] }, revision: ABSENT_REVISION });
  });

  it("round-trips a commit in the documented file format", async () => {
    const store = createAllowlistFileStore(file, GUILD_ID);
    const next = allowlistOf(entry(CH_SUPPORT, "support", { visibility: "restricted" }), entry(CH_ANNOUNCE, "news", { type: "announcement" }));
    await store.commit(next, ABSENT_REVISION);

    const raw = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    expect(raw).toMatchObject({ version: 1, guild_id: GUILD_ID });
    expect((raw.channels as Record<string, unknown>[])[0]).toEqual({
      id: CH_SUPPORT,
      name: "support",
      type: "text",
      visibility: "restricted",
      source: "proposal",
      added_at: NOW_ISO,
    });

    const reloaded = await store.load();
    expect(reloaded.allowlist).toEqual(next);
    expect(reloaded.revision).not.toBe(ABSENT_REVISION);
  });

  it("leaves no temporary file behind after a successful commit", async () => {
    const store = createAllowlistFileStore(file, GUILD_ID);
    await store.commit(allowlistOf(entry(CH_SUPPORT, "support")), ABSENT_REVISION);
    const names = await readdir(path.dirname(file));
    expect(names).toEqual(["allowlist.json"]);
  });

  it("keeps the previous file intact when the rename fails, and removes the temporary file", async () => {
    const store = createAllowlistFileStore(file, GUILD_ID);
    await store.commit(allowlistOf(entry(CH_SUPPORT, "support")), ABSENT_REVISION);
    const before = await readFile(file, "utf8");
    const revision = (await store.load()).revision;

    vi.mocked(fsp.rename).mockRejectedValueOnce(new Error("disk went away"));
    expect(await codeOf(store.commit(allowlistOf(entry(CH_ANNOUNCE, "news")), revision))).toBe("ALLOWLIST_WRITE_FAILED");

    expect(await readFile(file, "utf8")).toBe(before);
    expect(await readdir(path.dirname(file))).toEqual(["allowlist.json"]);
  });

  it("refuses to load a corrupt file and never overwrites it", async () => {
    const store = createAllowlistFileStore(file, GUILD_ID);
    await store.commit(allowlistOf(), ABSENT_REVISION);
    await writeFile(file, "{ not json", "utf8");

    expect(await codeOf(store.load())).toBe("CONFIG_INVALID");
    expect(await codeOf(store.commit(allowlistOf(entry(CH_SUPPORT, "support")), ABSENT_REVISION))).toBe("CONFIG_INVALID");
    expect(await readFile(file, "utf8")).toBe("{ not json");
  });

  it("rejects a file that fails schema validation", async () => {
    const store = createAllowlistFileStore(file, GUILD_ID);
    await store.commit(allowlistOf(), ABSENT_REVISION);
    const bad = { version: 1, guild_id: GUILD_ID, channels: [{ id: "abc", name: "x", type: "text", visibility: "public", source: "proposal", added_at: NOW_ISO }] };
    await writeFile(file, JSON.stringify(bad), "utf8");
    expect(await codeOf(store.load())).toBe("CONFIG_INVALID");
  });

  it("rejects duplicate ids and unknown keys", async () => {
    const store = createAllowlistFileStore(file, GUILD_ID);
    await store.commit(allowlistOf(), ABSENT_REVISION);
    const dup = { version: 1, guild_id: GUILD_ID, channels: [entryJson(CH_SUPPORT), entryJson(CH_SUPPORT)] };
    await writeFile(file, JSON.stringify(dup), "utf8");
    expect(await codeOf(store.load())).toBe("CONFIG_INVALID");
    const extra = { version: 1, guild_id: GUILD_ID, channels: [], surprise: true };
    await writeFile(file, JSON.stringify(extra), "utf8");
    expect(await codeOf(store.load())).toBe("CONFIG_INVALID");
  });

  it("refuses a file that belongs to another guild", async () => {
    const other = createAllowlistFileStore(file, GUILD_ID);
    await other.commit(allowlistOf(), ABSENT_REVISION);
    const different = createAllowlistFileStore(file, "999999999999999999");
    expect(await codeOf(different.load())).toBe("CONFIG_INVALID");
  });

  it("refuses a commit made against a stale revision", async () => {
    const store = createAllowlistFileStore(file, GUILD_ID);
    await store.commit(allowlistOf(), ABSENT_REVISION);
    const stale = (await store.load()).revision;
    await store.commit(allowlistOf(entry(CH_SUPPORT, "support")), stale);
    expect(await codeOf(store.commit(allowlistOf(), stale))).toBe("PROPOSAL_INVALID");
  });

  it("two commits built on the same revision, run concurrently, yield one success and the file holds only the winner", async () => {
    const store = createAllowlistFileStore(file, GUILD_ID);
    await store.commit(allowlistOf(), ABSENT_REVISION);
    const base = (await store.load()).revision;

    const results = await Promise.allSettled([
      store.commit(allowlistOf(entry(CH_SUPPORT, "support")), base),
      store.commit(allowlistOf(entry(CH_ANNOUNCE, "news", { type: "announcement" })), base),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0]?.reason as AppError).code).toBe("PROPOSAL_INVALID");

    const winner = results[0]?.status === "fulfilled" ? CH_SUPPORT : CH_ANNOUNCE;
    const onDisk = (await store.load()).allowlist.channels.map((c) => c.id);
    expect(onDisk).toEqual([winner]);
  });

  it("refuses to write a file that fails full schema validation (51 entries) and leaves it untouched", async () => {
    const store = createAllowlistFileStore(file, GUILD_ID);
    await store.commit(allowlistOf(entry(CH_SUPPORT, "support")), ABSENT_REVISION);
    const before = await readFile(file, "utf8");
    const revision = (await store.load()).revision;

    const fifty = Array.from({ length: 51 }, (_, i) => entry((BigInt(CH_SUPPORT) + BigInt(i) * 1000n + 1n).toString(), `c${i}`));
    expect(await codeOf(store.commit(allowlistOf(...fifty), revision))).toBe("ALLOWLIST_WRITE_FAILED");

    expect(await readFile(file, "utf8")).toBe(before);
    expect(await readdir(path.dirname(file))).toEqual(["allowlist.json"]);
  });
});

function entryJson(id: string) {
  return { id, name: "support", type: "text", visibility: "public", source: "proposal", added_at: NOW_ISO };
}
