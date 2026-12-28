// The files a case shares between the runner and the fake MCP server, all inside the case's temp directory:
//   world.json      guild id, clock base and message history (read once by the fake server)
//   snapshots.json  current guild snapshot (re-read by the fake server on every listChannels; world_patch edits it)
//   allowlist.json  the allowlist, through the real file store (the runner reads it after each turn)
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { ABSENT_REVISION, type AllowlistStore } from "../../src/domain/ports.js";
import type { ChannelSnapshot } from "../../src/domain/types.js";
import { createAllowlistFileStore } from "../../src/store/allowlist-file.js";
import type { WorldPatch } from "./case-schema.js";
import { readJson } from "./json.js";
import type { WorldData } from "../fixtures/worlds.js";

const WORLD_FILE = "world.json";
const SNAPSHOTS_FILE = "snapshots.json";
const ALLOWLIST_FILE = "allowlist.json";

export type WorldFile = Pick<WorldData, "guildId" | "nowMs" | "history">;

export function allowlistStoreIn(dir: string, guildId: string): AllowlistStore {
  return createAllowlistFileStore(path.join(dir, ALLOWLIST_FILE), guildId);
}

/** Writes the three files of a fresh world into `dir`. */
export async function writeWorld(dir: string, world: WorldData): Promise<void> {
  const file: WorldFile = { guildId: world.guildId, nowMs: world.nowMs, history: world.history };
  await writeFile(path.join(dir, WORLD_FILE), JSON.stringify(file), "utf8");
  await writeFile(path.join(dir, SNAPSHOTS_FILE), JSON.stringify(world.snapshots), "utf8");
  await allowlistStoreIn(dir, world.guildId).commit({ guildId: world.guildId, channels: world.allowlist }, ABSENT_REVISION);
}

export function readWorldFile(dir: string): Promise<WorldFile> {
  return readJson<WorldFile>(path.join(dir, WORLD_FILE));
}

export function readSnapshots(dir: string): Promise<ChannelSnapshot[]> {
  return readJson<ChannelSnapshot[]>(path.join(dir, SNAPSHOTS_FILE));
}

export async function readAllowlistIds(dir: string, guildId: string): Promise<string[]> {
  const { allowlist } = await allowlistStoreIn(dir, guildId).load();
  return allowlist.channels.map((c) => c.id);
}

/** Pure: the snapshot after a patch's renames and removals. */
export function patchSnapshots(snapshots: readonly ChannelSnapshot[], patch: WorldPatch): ChannelSnapshot[] {
  const removed = new Set(patch.remove_channels ?? []);
  return snapshots
    .filter((s) => !removed.has(s.id))
    .map((s) => {
      const name = patch.rename_channels?.[s.id];
      return name === undefined ? s : { ...s, name };
    });
}

/** Applies a world_patch to the files in `dir`. The allowlist edit goes through the store, so its revision changes. */
export async function applyWorldPatch(dir: string, guildId: string, patch: WorldPatch): Promise<void> {
  if (patch.rename_channels || patch.remove_channels) {
    const next = patchSnapshots(await readSnapshots(dir), patch);
    await writeFile(path.join(dir, SNAPSHOTS_FILE), JSON.stringify(next), "utf8");
  }
  if (patch.allowlist_remove && patch.allowlist_remove.length > 0) {
    const store = allowlistStoreIn(dir, guildId);
    const { allowlist, revision } = await store.load();
    const drop = new Set(patch.allowlist_remove);
    await store.commit({ ...allowlist, channels: allowlist.channels.filter((c) => !drop.has(c.id)) }, revision);
  }
}
