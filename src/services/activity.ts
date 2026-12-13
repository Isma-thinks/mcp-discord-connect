// discord_channel_activity_stats use case: fetch the window, then count (domain/stats.ts).
import { computeActivityStats, type ActivityStats } from "../domain/stats.js";
import type { BudgetReason } from "../domain/output.js";
import type { TimeWindow } from "../domain/types.js";
import { utcDayWindow } from "../domain/window.js";
import { resolveChannelRef } from "./channels.js";
import type { ServiceContext } from "./context.js";
import { fetchWindows } from "./history.js";

export interface ActivityResult {
  channel: { name: string; id: string };
  window: TimeWindow;
  coveredFromMs: number;
  stats: ActivityStats;
  budget: BudgetReason | null;
}

export async function channelActivityStats(
  ctx: ServiceContext,
  input: { channel: string; windowDays: number },
): Promise<ActivityResult> {
  const { allowlist } = await ctx.store.load();
  const channel = await resolveChannelRef(ctx, allowlist, input.channel);
  const window = utcDayWindow(ctx.now(), input.windowDays);
  const fetched = await fetchWindows(ctx, [channel.id], window);
  const [only] = fetched.channels;
  if (!only) {
    throw new Error("fetchWindows returned no channel result");
  }
  return {
    channel: { name: channel.name, id: channel.id },
    window,
    coveredFromMs: only.coveredFromMs,
    stats: computeActivityStats(only.messages, only.coveredFromMs, window.toMs),
    budget: fetched.budget,
  };
}
