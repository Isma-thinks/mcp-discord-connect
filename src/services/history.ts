// Paged fetch with a page budget and a time budget, shared across channels (round-robin: one page per channel per round).
import type { Message, TimeWindow } from "../domain/types.js";
import { MAX_CALL_MILLIS, MAX_PAGES_PER_CALL, type BudgetReason } from "../domain/output.js";
import { resolveChannelRef } from "./channels.js";
import type { ServiceContext } from "./context.js";

export const PAGE_SIZE = 100;

export interface ChannelFetch {
  channelId: string;
  /** Messages inside the window, newest first. */
  messages: Message[];
  /** False when a budget stopped the paging before the window start was reached. */
  complete: boolean;
  /** Start of the period the messages cover, in epoch milliseconds. */
  coveredFromMs: number;
}

export interface FetchResult {
  channels: ChannelFetch[];
  /** The budget that stopped the work, or null when every channel finished. */
  budget: BudgetReason | null;
}

interface Cursor {
  channelId: string;
  messages: Message[];
  before?: string;
  done: boolean;
}

export async function fetchWindows(
  ctx: ServiceContext,
  channelIds: readonly string[],
  window: TimeWindow,
): Promise<FetchResult> {
  const cursors: Cursor[] = channelIds.map((channelId) => ({ channelId, messages: [], done: false }));
  const started = ctx.now();
  let pages = 0;
  let stop: BudgetReason | null = null;

  while (cursors.some((c) => !c.done) && stop === null) {
    for (const cursor of cursors.filter((c) => !c.done)) {
      if (pages >= MAX_PAGES_PER_CALL) {
        stop = "page_budget";
        break;
      }
      if (ctx.now() - started >= MAX_CALL_MILLIS) {
        stop = "time_budget";
        break;
      }
      const page = await ctx.port.fetchMessages(cursor.channelId, { before: cursor.before, limit: PAGE_SIZE });
      pages++;

      let reachedOlder = false;
      for (const message of page) {
        const createdMs = Date.parse(message.createdAt);
        if (createdMs < window.fromMs) {
          reachedOlder = true;
          break;
        }
        if (createdMs <= window.toMs) {
          cursor.messages.push(message);
        }
      }
      const last = page[page.length - 1];
      if (reachedOlder || page.length < PAGE_SIZE || last === undefined) {
        cursor.done = true;
      } else {
        cursor.before = last.id;
      }
    }
  }

  return {
    budget: stop,
    channels: cursors.map((c) => ({
      channelId: c.channelId,
      messages: c.messages,
      complete: c.done,
      coveredFromMs: c.done ? window.fromMs : oldestOrEnd(c.messages, window.toMs),
    })),
  };
}

export interface RecentPage {
  channel: { name: string; id: string };
  /** One page, newest first, as fetched (before the output cap). */
  messages: Message[];
  /** True when the page was full, so older messages may exist. */
  pageFull: boolean;
}

/** discord_get_recent_messages use case: one page from one allowlisted channel. */
export async function readRecentMessages(
  ctx: ServiceContext,
  input: { channel: string; limit: number; beforeMessageId?: string },
): Promise<RecentPage> {
  const { allowlist } = await ctx.store.load();
  const channel = await resolveChannelRef(ctx, allowlist, input.channel);
  const messages = await ctx.port.fetchMessages(channel.id, {
    before: input.beforeMessageId,
    limit: input.limit,
  });
  return {
    channel: { name: channel.name, id: channel.id },
    messages,
    pageFull: messages.length === input.limit,
  };
}

function oldestOrEnd(messages: readonly Message[], endMs: number): number {
  if (messages.length === 0) return endMs;
  return Math.min(...messages.map((m) => Date.parse(m.createdAt)));
}
