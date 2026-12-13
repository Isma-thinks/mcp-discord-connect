// Shared dependencies of the use cases. Services know ports, the clock, and errors; never MCP or discord.js.
import type { AllowlistStore, DiscordPort } from "../domain/ports.js";

export interface ServiceContext {
  port: DiscordPort;
  store: AllowlistStore;
  guildId: string;
  /** Epoch milliseconds. Injected so tests can drive time. */
  now: () => number;
}

/** Echoed user input in failure texts is cut to 64 characters and quoted (TOOL_DESIGN section 9). */
export function echo(input: string): string {
  return `"${input.slice(0, 64)}"`;
}
