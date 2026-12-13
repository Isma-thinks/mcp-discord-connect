// Environment parsing and validation. Messages name variables, never their values.
import { z } from "zod";
import { ALLOWLIST_CAP, CHANNEL_ID_PATTERN, isChannelId } from "../domain/allowlist.js";
import { configInvalid } from "../errors.js";
import { resolveAllowlistPath } from "./paths.js";

export interface Config {
  readonly token: string;
  readonly guildId: string;
  /** Ids used only to seed a new allowlist file. */
  readonly seedChannelIds: readonly string[];
  readonly allowlistPath: string;
}

// Values the path resolution reads are trimmed here, once, by the schema.
const envSchema = z.object({
  DISCORD_BOT_TOKEN: z.string().trim().min(1),
  DISCORD_GUILD_ID: z.string().trim().regex(CHANNEL_ID_PATTERN),
  DISCORD_ALLOWED_CHANNEL_IDS: z.string().optional(),
  DISCORD_ALLOWLIST_PATH: z.string().trim().optional(),
  APPDATA: z.string().trim().optional(),
  XDG_CONFIG_HOME: z.string().trim().optional(),
});

function parseSeeds(raw: string | undefined): string[] {
  const seeds = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (seeds.some((s) => !isChannelId(s))) {
    throw configInvalid("DISCORD_ALLOWED_CHANNEL_IDS contains an invalid channel id (expected 17 to 20 digits).");
  }
  if (new Set(seeds).size !== seeds.length) {
    throw configInvalid("DISCORD_ALLOWED_CHANNEL_IDS contains duplicate channel ids.");
  }
  if (seeds.length > ALLOWLIST_CAP) {
    throw configInvalid(`DISCORD_ALLOWED_CHANNEL_IDS holds more than ${ALLOWLIST_CAP} channels.`);
  }
  return seeds;
}

export function loadConfig(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  homedir: string,
): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))];
    const hint = names.includes("DISCORD_GUILD_ID") ? " (expected 17 to 20 digits)" : "";
    throw configInvalid(`${names.join(", ")} missing or invalid${hint}.`);
  }
  const data = parsed.data;
  return Object.freeze({
    token: data.DISCORD_BOT_TOKEN,
    guildId: data.DISCORD_GUILD_ID,
    seedChannelIds: Object.freeze(parseSeeds(data.DISCORD_ALLOWED_CHANNEL_IDS)),
    allowlistPath: resolveAllowlistPath(
      {
        DISCORD_ALLOWLIST_PATH: data.DISCORD_ALLOWLIST_PATH,
        APPDATA: data.APPDATA,
        XDG_CONFIG_HOME: data.XDG_CONFIG_HOME,
      },
      platform,
      homedir,
    ),
  });
}
