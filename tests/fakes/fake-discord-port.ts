// In-memory DiscordPort with scripted pages, snapshots and errors. Records calls. No network, no timers.
import type { DiscordPort } from "../../src/domain/ports.js";
import type { ChannelSnapshot, Message } from "../../src/domain/types.js";

export interface FakePortScript {
  /** Pages per channel, served in order. Once exhausted, an empty page is returned. */
  pages?: Record<string, Message[][]>;
  snapshots?: ChannelSnapshot[];
  /** Errors thrown by fetchMessages for a channel. */
  fetchErrors?: Record<string, Error>;
  /** Error thrown by listChannels. */
  listError?: Error;
}

export class FakeDiscordPort implements DiscordPort {
  readonly fetchCalls: { channelId: string; before: string | undefined; limit: number }[] = [];
  listCalls = 0;
  private readonly pages: Map<string, Message[][]>;

  constructor(public script: FakePortScript = {}) {
    this.pages = new Map(Object.entries(script.pages ?? {}).map(([id, p]) => [id, [...p]]));
  }

  async listChannels(_guildId: string): Promise<ChannelSnapshot[]> {
    this.listCalls++;
    if (this.script.listError) throw this.script.listError;
    return this.script.snapshots ?? [];
  }

  async fetchMessages(channelId: string, opts: { before?: string; limit: number }): Promise<Message[]> {
    this.fetchCalls.push({ channelId, before: opts.before, limit: opts.limit });
    const error = this.script.fetchErrors?.[channelId];
    if (error) throw error;
    const queue = this.pages.get(channelId) ?? [];
    return queue.shift() ?? [];
  }

  get fetchCount(): number {
    return this.fetchCalls.length;
  }
}
