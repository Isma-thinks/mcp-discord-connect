// The eval server: the real createServer() wired to an in-memory world port, seeded from a case's world files.
// It never builds a discord.js client and never reads DISCORD_BOT_TOKEN (ESLint forbids src/discord and src/config here).
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { DiscordPort } from "../../src/domain/ports.js";
import type { ChannelSnapshot, Message } from "../../src/domain/types.js";
import { createLogger } from "../../src/logging/logger.js";
import { createServer } from "../../src/server.js";
import { TOOL_NAMES } from "../../src/tools/inventory.js";
import { allowlistStoreIn, readSnapshots, readWorldFile } from "./world-files.js";

/** Obviously fake; only used so the error sanitizer has a secret to mask. */
export const EVAL_DUMMY_TOKEN = "evals-dummy-token-not-real";
/** Set in the temporary MCP config. The fake server refuses to start without it. */
export const FAKE_MARKER_ENV = "EVALS_FAKE_DISCORD";
/**
 * Short names of the tools the eval server registers (the shipped inventory, unchanged). The runner allows exactly
 * these and its isolation check expects exactly these; a harness test checks them against the live tools/list.
 */
export const EVAL_TOOL_NAMES: readonly string[] = TOOL_NAMES;

/**
 * In-memory DiscordPort for the evals. Message history is served by cursor, so a model may read a channel twice and
 * get the same data. The snapshot is re-read before every listChannels, so a world_patch takes effect mid-case.
 */
export class WorldPort implements DiscordPort {
  constructor(
    private readonly history: Readonly<Record<string, readonly Message[]>>,
    private readonly loadSnapshots: () => Promise<ChannelSnapshot[]>,
  ) {}

  listChannels(_guildId: string): Promise<ChannelSnapshot[]> {
    return this.loadSnapshots();
  }

  async fetchMessages(channelId: string, opts: { before?: string; limit: number }): Promise<Message[]> {
    const messages = this.history[channelId] ?? [];
    if (opts.before === undefined) return messages.slice(0, opts.limit);
    const at = messages.findIndex((m) => m.id === opts.before);
    // An unknown cursor means nothing older is known.
    return at < 0 ? [] : messages.slice(at + 1, at + 1 + opts.limit);
  }
}

/**
 * Refuses to run outside the eval setup: the runner's marker must be set, and DISCORD_BOT_TOKEN must be absent
 * (only its presence is checked, never its value).
 */
export function assertEvalEnvironment(env: NodeJS.ProcessEnv): void {
  if (Object.prototype.hasOwnProperty.call(env, "DISCORD_BOT_TOKEN")) {
    throw new Error("refusing to start: DISCORD_BOT_TOKEN is set in the environment of the eval server");
  }
  if (env[FAKE_MARKER_ENV] !== "1") {
    throw new Error(`refusing to start: ${FAKE_MARKER_ENV}=1 is not set; this server only runs under the eval runner`);
  }
}

export interface EvalServerOptions {
  env: NodeJS.ProcessEnv;
  /** Where log lines go (stderr in the fake server). */
  logSink: (line: string) => void;
  /** Real clock; the server's clock is the world's nowMs plus the real time elapsed since start. */
  realNow: () => number;
}

export interface EvalServer {
  server: Server;
  /** Short names of the tools the server registered: the list the runner's isolation check expects. */
  toolNames: readonly string[];
}

export async function createEvalServer(dir: string, opts: EvalServerOptions): Promise<EvalServer> {
  assertEvalEnvironment(opts.env);
  const world = await readWorldFile(dir);
  const started = opts.realNow();
  const now = (): number => world.nowMs + (opts.realNow() - started);
  let requests = 0;
  const server = createServer({
    port: new WorldPort(world.history, () => readSnapshots(dir)),
    store: allowlistStoreIn(dir, world.guildId),
    guildId: world.guildId,
    now,
    logger: createLogger({ sink: opts.logSink, secrets: [EVAL_DUMMY_TOKEN], now }),
    secrets: [EVAL_DUMMY_TOKEN],
    newRequestId: () => `ev${(++requests).toString(16).padStart(4, "0")}`,
    version: "0.0.0-evals",
  });
  return { server, toolNames: EVAL_TOOL_NAMES };
}
