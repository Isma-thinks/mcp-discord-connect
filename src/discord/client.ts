// Creates the discord.js client. Non-privileged intents plus MessageContent. No event listeners (ADR-0006).
import { Client, GatewayIntentBits, Options } from "discord.js";

/** Cache settings: message bodies are read per call and never kept in memory (MessageManager cache size 0). */
export const CLIENT_CACHE_SETTINGS = { ...Options.DefaultMakeCacheSettings, MessageManager: 0 };

export function createDiscordClient(): Client {
  return new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
    makeCache: Options.cacheWithLimits(CLIENT_CACHE_SETTINGS),
  });
}
