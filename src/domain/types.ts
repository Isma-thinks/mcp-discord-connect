// Plain data shared by domain, services, store and adapter. No behavior here.

export type ChannelType =
  | "text"
  | "announcement"
  | "forum"
  | "voice"
  | "stage"
  | "category"
  | "thread"
  | "other";

/** Type recorded in an allowlist entry. "unknown" for entries seeded from the environment. */
export const ENTRY_TYPES = ["text", "announcement", "forum", "unknown"] as const;
export type EntryType = (typeof ENTRY_TYPES)[number];

export const VISIBILITIES = ["public", "restricted", "unknown"] as const;
export type Visibility = (typeof VISIBILITIES)[number];

/** How an allowlist entry got on the list: the environment seed, or a confirmed proposal. */
export const ENTRY_SOURCES = ["env_seed", "proposal"] as const;
export type EntrySource = (typeof ENTRY_SOURCES)[number];

/** One channel of the configured guild, with the bot's permission facts. */
export interface ChannelSnapshot {
  id: string;
  guildId: string;
  name: string;
  type: ChannelType;
  parentName: string | null;
  nsfw: boolean;
  botCanView: boolean;
  botCanReadHistory: boolean;
  everyoneCanView: boolean;
}

export interface GuildSnapshot {
  guildId: string;
  channels: ChannelSnapshot[];
}

/** A message normalized from discord.js. Attachments, embeds, reactions and members are dropped. */
export interface Message {
  id: string;
  channelId: string;
  authorId: string;
  authorIsBot: boolean;
  /** ISO 8601 UTC. */
  createdAt: string;
  content: string;
  referencedMessageId: string | null;
  threadId: string | null;
  hasAttachments: boolean;
}

export interface AllowlistEntry {
  id: string;
  name: string;
  type: EntryType;
  visibility: Visibility;
  source: EntrySource;
  /** ISO 8601 UTC. */
  addedAt: string;
}

export interface Allowlist {
  guildId: string;
  channels: AllowlistEntry[];
}

export interface TimeWindow {
  fromMs: number;
  toMs: number;
}
