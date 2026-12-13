// The DiscordPort implementation on discord.js v14. Read methods only (ARCHITECTURE rule 10).
// Every Discord error is translated to AppError here; no raw object leaves this file.
import { PermissionFlagsBits, type Client, type Message as DiscordMessage } from "discord.js";
import { ELIGIBLE_TYPES } from "../domain/allowlist.js";
import type { DiscordPort } from "../domain/ports.js";
import { AppError } from "../errors.js";
import { mapDiscordError } from "./errors.js";
import {
  mapChannelType,
  sortChannels,
  toChannelSnapshot,
  toMessage,
  type RawChannel,
  type RawMessage,
} from "./mapping.js";

function toRawMessage(m: DiscordMessage): RawMessage {
  return {
    id: m.id,
    channelId: m.channelId,
    createdAt: new Date(m.createdTimestamp).toISOString(),
    content: m.content,
    authorId: m.author.id,
    authorIsBot: m.author.bot,
    referencedMessageId: m.reference?.messageId ?? null,
    threadId: m.thread?.id ?? null,
    hasAttachments: m.attachments.size > 0,
  };
}

async function guard<T>(run: () => Promise<T>, channelId?: string): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw mapDiscordError(err, channelId);
  }
}

export function createDiscordPort(client: Client, configuredGuildId: string): DiscordPort {
  return {
    async listChannels(guildId) {
      return guard(async () => {
        const guild = await client.guilds.fetch(guildId);
        const me = guild.members.me ?? (await guild.members.fetchMe());
        const everyone = guild.roles.everyone;
        const channels = await guild.channels.fetch();

        const raws: RawChannel[] = [];
        for (const channel of channels.values()) {
          if (channel === null) continue;
          const mine = channel.permissionsFor(me);
          const open = channel.permissionsFor(everyone);
          const parent = channel.parent;
          raws.push({
            id: channel.id,
            guildId: guild.id,
            name: channel.name,
            type: channel.type,
            parentName: parent?.name ?? null,
            parentPosition: parent?.rawPosition ?? -1,
            position: channel.rawPosition ?? 0,
            nsfw: "nsfw" in channel ? channel.nsfw : false,
            botCanView: mine?.has(PermissionFlagsBits.ViewChannel) ?? false,
            botCanReadHistory: mine?.has(PermissionFlagsBits.ReadMessageHistory) ?? false,
            everyoneCanView: open?.has(PermissionFlagsBits.ViewChannel) ?? false,
          });
        }
        return sortChannels(raws).map(toChannelSnapshot);
      });
    },

    async fetchMessages(channelId, opts) {
      return guard(async () => {
        const channel = await client.channels.fetch(channelId);
        if (!channel || channel.isDMBased() || !("guildId" in channel) || channel.guildId !== configuredGuildId) {
          throw new AppError("CHANNEL_NOT_ALLOWED", `Channel ${channelId} is not a channel of the configured server.`);
        }
        if (!channel.isTextBased() || !ELIGIBLE_TYPES.includes(mapChannelType(channel.type))) {
          throw new AppError("CHANNEL_NOT_ALLOWED", `Channel ${channelId} is not a text or announcement channel, so this server does not read it.`);
        }
        if ("nsfw" in channel && channel.nsfw) {
          throw new AppError("CHANNEL_NOT_ALLOWED", `Channel ${channelId} is marked NSFW and cannot be read.`);
        }
        const messages = await channel.messages.fetch({ limit: opts.limit, before: opts.before });
        return [...messages.values()].map((m) => toMessage(toRawMessage(m)));
      }, channelId);
    },
  };
}
