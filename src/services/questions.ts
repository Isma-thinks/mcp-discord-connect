// discord_find_unanswered_questions use case: fetch each window, then detect (domain/questions.ts).
import { detectUnanswered, type UnansweredCandidate } from "../domain/questions.js";
import type { BudgetReason } from "../domain/output.js";
import type { Message, TimeWindow } from "../domain/types.js";
import { hoursWindow } from "../domain/window.js";
import { type AllowedChannelList, listAllowedChannels, resolveChannelRef } from "./channels.js";
import type { ServiceContext } from "./context.js";
import { fetchWindows } from "./history.js";

export interface UnansweredItem extends UnansweredCandidate {
  channel: { name: string; id: string };
}

export interface UnansweredResult {
  window: TimeWindow;
  /** The period covered by every scanned channel. Equals window.fromMs when nothing was cut. */
  coveredFromMs: number;
  /** Oldest first. The caller applies the item cap. */
  items: UnansweredItem[];
  /** All fetched messages, for per-call author labels. */
  messages: Message[];
  budget: BudgetReason | null;
}

export async function findUnansweredQuestions(
  ctx: ServiceContext,
  input: { channels: readonly string[]; windowHours: number; minAgeMinutes: number },
): Promise<UnansweredResult> {
  const { allowlist } = await ctx.store.load();
  // One snapshot of the allowed channels serves every name reference in this call.
  let listing: Promise<AllowedChannelList> | undefined;
  const allowed = (): Promise<AllowedChannelList> => (listing ??= listAllowedChannels(ctx, allowlist));

  const resolved = new Map<string, { id: string; name: string }>();
  for (const ref of input.channels) {
    const channel = await resolveChannelRef(ctx, allowlist, ref, allowed);
    resolved.set(channel.id, channel);
  }

  const nowMs = ctx.now();
  const window = hoursWindow(nowMs, input.windowHours);
  const fetched = await fetchWindows(ctx, [...resolved.keys()], window);

  const items: UnansweredItem[] = [];
  const messages: Message[] = [];
  for (const channelFetch of fetched.channels) {
    const channel = resolved.get(channelFetch.channelId);
    if (!channel) continue;
    messages.push(...channelFetch.messages);
    for (const candidate of detectUnanswered(channelFetch.messages, {
      nowMs,
      minAgeMs: input.minAgeMinutes * 60_000,
    })) {
      items.push({ ...candidate, channel: { name: channel.name, id: channel.id } });
    }
  }
  // Sort on keys computed once per item, not by parsing dates inside the comparator.
  const keyed = items.map((item) => ({ item, askedAt: Date.parse(item.message.createdAt) }));
  keyed.sort((a, b) => a.askedAt - b.askedAt);

  return {
    window,
    coveredFromMs: Math.max(...fetched.channels.map((c) => c.coveredFromMs), window.fromMs),
    items: keyed.map((k) => k.item),
    messages,
    budget: fetched.budget,
  };
}
