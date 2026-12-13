// Factories for domain objects. Placeholder ids only (ARCHITECTURE rule 21).
import type { Allowlist, AllowlistEntry, ChannelSnapshot, Message } from "../../src/domain/types.js";

export const GUILD_ID = "100000000000000000";
export const CH_SUPPORT = "100000000000000001";
export const CH_ANNOUNCE = "100000000000000002";
export const CH_PATREON = "100000000000000005";
export const CH_STAFF = "100000000000000006";
export const CH_VOICE = "100000000000000009";
export const USER_A = "200000000000000001";
export const USER_B = "200000000000000002";
export const BOT_ID = "200000000000000003";

/** 2026-12-10T09:30:00Z */
export const NOW_ISO = "2026-12-10T09:30:00.000Z";
export const NOW = Date.parse(NOW_ISO);
export const MINUTE = 60_000;
export const HOUR = 3_600_000;

export function channel(overrides: Partial<ChannelSnapshot> & { id: string }): ChannelSnapshot {
  return {
    guildId: GUILD_ID,
    name: "general",
    type: "text",
    parentName: "Info",
    nsfw: false,
    botCanView: true,
    botCanReadHistory: true,
    everyoneCanView: true,
    ...overrides,
  };
}

export function message(overrides: Partial<Message> & { id: string; createdAt: string }): Message {
  return {
    channelId: CH_SUPPORT,
    authorId: USER_A,
    authorIsBot: false,
    content: "hello there",
    referencedMessageId: null,
    threadId: null,
    hasAttachments: false,
    ...overrides,
  };
}

/** A message `minutesAgo` before NOW. Ids are derived from `seq` so they sort by time. */
export function messageAgo(seq: number, minutesAgo: number, overrides: Partial<Message> = {}): Message {
  const createdAt = new Date(NOW - minutesAgo * MINUTE).toISOString();
  const id = String(100_000_000_000_000_000 + seq);
  return message({ id, createdAt, ...overrides });
}

export function entry(id: string, name: string, overrides: Partial<AllowlistEntry> = {}): AllowlistEntry {
  return {
    id,
    name,
    type: "text",
    visibility: "public",
    source: "proposal",
    addedAt: NOW_ISO,
    ...overrides,
  };
}

export function allowlistOf(...entries: AllowlistEntry[]): Allowlist {
  return { guildId: GUILD_ID, channels: entries };
}

/** A controllable clock. Time moves only when advance() is called. */
export function makeClock(startMs: number = NOW) {
  let t = startMs;
  return {
    now: (): number => t,
    advance(ms: number): void {
      t += ms;
    },
  };
}
