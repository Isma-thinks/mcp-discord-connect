// Discord REST and gateway errors -> AppError. The raw error (headers, tokens, bodies) is never forwarded.
import { AppError } from "../errors.js";

const UNAVAILABLE_CODES = new Set(["ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED"]);

interface DiscordishError {
  code?: unknown;
  status?: unknown;
  name?: unknown;
}

export function mapDiscordError(err: unknown, channelId?: string): AppError {
  if (err instanceof AppError) return err;
  const e: DiscordishError = typeof err === "object" && err !== null ? (err as DiscordishError) : {};
  const where = channelId ? `channel ${channelId}` : "the requested channel";

  if (e.code === 10003) {
    return new AppError(
      "CHANNEL_NOT_FOUND",
      `The allowed channel with id ${channelId ?? "(unknown)"} no longer exists in Discord. The server owner may need to update the allowlist.`,
      { cause: err },
    );
  }
  if (e.code === 50001) {
    return new AppError(
      "ACCESS_DENIED",
      `The bot cannot access ${where}. The server owner must check its View Channel and Read Message History permissions.`,
      { cause: err },
    );
  }
  if (e.code === 50013) {
    return new AppError("PERMISSION_DENIED", `Discord refused the read for ${where} (missing permission). Tell the user.`, {
      cause: err,
    });
  }
  if (e.status === 429 || e.name === "RateLimitError") {
    return new AppError("RATE_LIMITED", "Discord is rate-limiting this server. Try again later, when the user asks again.", {
      cause: err,
    });
  }
  const network = typeof e.code === "string" && UNAVAILABLE_CODES.has(e.code);
  if ((typeof e.status === "number" && e.status >= 500) || network) {
    return new AppError("DISCORD_UNAVAILABLE", "Discord did not respond. Try once more if the user wants, then report it.", {
      cause: err,
    });
  }
  return new AppError("INTERNAL", "Unexpected Discord error.", { cause: err });
}
