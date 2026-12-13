// Raw channel and message shapes -> domain types. Pure: takes plain objects, never imports discord.js.
import type { ChannelSnapshot, ChannelType, Message } from "../domain/types.js";

/** Discord API channel type numbers (discord-api-types ChannelType). */
export const DISCORD_CHANNEL = {
  GUILD_TEXT: 0,
  GUILD_VOICE: 2,
  GUILD_CATEGORY: 4,
  GUILD_ANNOUNCEMENT: 5,
  ANNOUNCEMENT_THREAD: 10,
  PUBLIC_THREAD: 11,
  PRIVATE_THREAD: 12,
  GUILD_STAGE_VOICE: 13,
  GUILD_FORUM: 15,
} as const;

export interface RawChannel {
  id: string;
  guildId: string;
  name: string;
  type: number;
  parentName: string | null;
  parentPosition: number;
  position: number;
  nsfw: boolean;
  botCanView: boolean;
  botCanReadHistory: boolean;
  everyoneCanView: boolean;
}

export interface RawMessage {
  id: string;
  channelId: string;
  /** ISO 8601 UTC. */
  createdAt: string;
  content: string | null;
  authorId: string;
  authorIsBot: boolean;
  referencedMessageId: string | null;
  threadId: string | null;
  hasAttachments: boolean;
}

export function mapChannelType(raw: number): ChannelType {
  switch (raw) {
    case DISCORD_CHANNEL.GUILD_TEXT:
      return "text";
    case DISCORD_CHANNEL.GUILD_ANNOUNCEMENT:
      return "announcement";
    case DISCORD_CHANNEL.GUILD_FORUM:
      return "forum";
    case DISCORD_CHANNEL.GUILD_VOICE:
      return "voice";
    case DISCORD_CHANNEL.GUILD_STAGE_VOICE:
      return "stage";
    case DISCORD_CHANNEL.GUILD_CATEGORY:
      return "category";
    case DISCORD_CHANNEL.ANNOUNCEMENT_THREAD:
    case DISCORD_CHANNEL.PUBLIC_THREAD:
    case DISCORD_CHANNEL.PRIVATE_THREAD:
      return "thread";
    default:
      return "other";
  }
}

export function toChannelSnapshot(raw: RawChannel): ChannelSnapshot {
  return {
    id: raw.id,
    guildId: raw.guildId,
    name: raw.name,
    type: mapChannelType(raw.type),
    parentName: raw.parentName,
    nsfw: raw.nsfw,
    botCanView: raw.botCanView,
    botCanReadHistory: raw.botCanReadHistory,
    everyoneCanView: raw.everyoneCanView,
  };
}

/** Approximates Discord's channel order: grouped by parent category position, then by position. */
export function sortChannels(raws: readonly RawChannel[]): RawChannel[] {
  return [...raws].sort((a, b) => a.parentPosition - b.parentPosition || a.position - b.position);
}

export function toMessage(raw: RawMessage): Message {
  return {
    id: raw.id,
    channelId: raw.channelId,
    authorId: raw.authorId,
    authorIsBot: raw.authorIsBot,
    createdAt: raw.createdAt,
    content: raw.content ?? "",
    referencedMessageId: raw.referencedMessageId,
    threadId: raw.threadId,
    hasAttachments: raw.hasAttachments,
  };
}
