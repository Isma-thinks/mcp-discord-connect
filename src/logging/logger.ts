// JSON-line logger. Writes only through the injected sink (stderr in production). Redacts secrets from every line.

export type LogLevel = "debug" | "info" | "warn" | "error";

const RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

const TOKEN_SHAPE = /[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{20,}/g;
const BOT_HEADER = /Bot [A-Za-z0-9._-]{20,}/g;

/** Masks every occurrence of the given secrets, token-shaped strings, and `Bot <token>` headers. */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length > 0) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out.replace(TOKEN_SHAPE, "[REDACTED]").replace(BOT_HEADER, "[REDACTED]");
}

export interface Logger {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(bindings: Record<string, unknown>): Logger;
}

export interface LoggerOptions {
  level?: LogLevel;
  sink: (line: string) => void;
  secrets: readonly string[];
  /** Time is injected; this module never reads the clock itself. Returns epoch milliseconds. */
  now: () => number;
}

export function createLogger(opts: LoggerOptions): Logger {
  const minRank = RANK[opts.level ?? "info"];

  const build = (bindings: Record<string, unknown>): Logger => {
    const write = (level: LogLevel, msg: string, fields?: Record<string, unknown>): void => {
      if (RANK[level] < minRank) return;
      const record = { ts: new Date(opts.now()).toISOString(), level, msg, ...bindings, ...fields };
      opts.sink(redactSecrets(JSON.stringify(record), opts.secrets));
    };
    return {
      info: (msg, fields) => write("info", msg, fields),
      warn: (msg, fields) => write("warn", msg, fields),
      error: (msg, fields) => write("error", msg, fields),
      child: (extra) => build({ ...bindings, ...extra }),
    };
  };
  return build({});
}
