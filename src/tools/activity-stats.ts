import { z } from "zod";
import { budgetTruncation, truncationFields } from "../domain/output.js";
import { windowJson } from "../domain/window.js";
import { channelActivityStats } from "../services/activity.js";
import { boundedInt, channelRefSchema } from "./schema.js";
import type { ToolDefinition, ToolDeps } from "./registry.js";

const schema = z.strictObject({
  channel: channelRefSchema({
    describe: "The channel to measure: an id or a channel name. Must be on the allowlist.",
  }),
  window_days: boundedInt({
    name: "window_days",
    min: 1,
    max: 30,
    def: 7,
    describe: "Number of full UTC days back from now to count. Default 7, maximum 30.",
  }),
});

export const ACTIVITY_STATS_TOOL = "discord_channel_activity_stats";

export function activityStatsTool({ ctx }: ToolDeps): ToolDefinition<typeof schema> {
  return {
    name: ACTIVITY_STATS_TOOL,
    description: `Count messages in one allowed Discord channel over the last N full days (UTC): totals, messages per day, number of distinct members who posted, and the most active members by label. Returns counts only, never message text. Use it to measure how busy a channel is or who posts most. Do not use it to read or quote messages (use discord_get_recent_messages), and do not use it for thread activity, which v0.1 does not count. Counting stops after a fixed page budget; when truncated is true, the figures cover only from covered_from onward, so say so. Example: discord_channel_activity_stats({"channel": "support-questions", "window_days": 14})`,
    inputSchema: schema,
    async handle(input) {
      const result = await channelActivityStats(ctx, { channel: input.channel, windowDays: input.window_days });
      const { totals, perDay, topAuthors } = result.stats;
      return {
        channel: result.channel,
        ...windowJson(result.window, result.coveredFromMs, { requested_days: input.window_days }),
        totals: {
          messages: totals.messages,
          human_messages: totals.humanMessages,
          bot_messages: totals.botMessages,
          distinct_human_authors: totals.distinctHumanAuthors,
        },
        per_day: perDay.map((d) => ({ date_utc: d.dateUtc, messages: d.messages })),
        top_authors: topAuthors.map((a) => ({ author: a.label, messages: a.messages })),
        scope: "channel_messages_only",
        ...truncationFields(result.budget ? budgetTruncation(result.budget) : null),
      };
    },
  };
}
