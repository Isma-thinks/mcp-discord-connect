#!/usr/bin/env node
// Entry point. The only file that touches process.stdin or process.stdout, and only through the SDK transport.
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig, type Config } from "./config/config.js";
import { createDiscordClient } from "./discord/client.js";
import { createDiscordPort } from "./discord/adapter.js";
import { codeOf, reasonOf } from "./errors.js";
import { createLogger, type Logger } from "./logging/logger.js";
import { initializeAllowlist } from "./services/allowlist.js";
import { createAllowlistFileStore } from "./store/allowlist-file.js";
import { createServer } from "./server.js";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

const writeStderr = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

const now = (): number => Date.now();

// Boot logger: no secrets yet (the token is read by loadConfig). Used for startup failures and the crash line.
const boot = createLogger({ sink: writeStderr, secrets: [], now });

async function main(): Promise<void> {
  let config: Config;
  try {
    config = loadConfig(process.env, process.platform, homedir());
  } catch (err) {
    boot.error("startup failed", { code: codeOf(err), reason: reasonOf(err) });
    process.exitCode = 1;
    return;
  }

  const logger: Logger = createLogger({ sink: writeStderr, secrets: [config.token], now });
  const fail = (message: string, fields?: Record<string, unknown>): void => {
    logger.error(message, fields);
    process.exitCode = 1;
  };

  process.on("uncaughtException", (err) => {
    fail("uncaught exception", { stack: err.stack });
    process.exit(1);
  });
  process.on("unhandledRejection", (reason) => {
    fail("unhandled rejection", { stack: reason instanceof Error ? reason.stack : String(reason) });
    process.exit(1);
  });

  const store = createAllowlistFileStore(config.allowlistPath, config.guildId);
  try {
    await initializeAllowlist(store, config.guildId, config.seedChannelIds, now(), logger);
  } catch (err) {
    fail("allowlist could not be loaded", { code: codeOf(err), reason: reasonOf(err) });
    return;
  }

  const client = createDiscordClient();
  try {
    await client.login(config.token);
  } catch {
    // The raw error is not logged: it is not needed to act, and the owner should only see the generic reason.
    fail("could not log in to Discord", { reason: "Check DISCORD_BOT_TOKEN and network access." });
    return;
  }

  const server = createServer({
    port: createDiscordPort(client, config.guildId),
    store,
    guildId: config.guildId,
    now,
    logger,
    secrets: [config.token],
    newRequestId: () => randomBytes(3).toString("hex"),
    version,
  });

  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    logger.info("shutting down", { signal });
    await server.close();
    await client.destroy();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));

  await server.connect(new StdioServerTransport());
  logger.info("ready", { version });
}

main().catch((err: unknown) => {
  boot.error("startup crashed", { reason: reasonOf(err) });
  process.exitCode = 1;
});
