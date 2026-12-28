import { z } from "zod";
import { capList, excerpt, labelAuthors, labelOf, sizeCapHint, truncationFields } from "../domain/output.js";
import { HOUR_MS, windowJson } from "../domain/window.js";
import { findUnansweredQuestions } from "../services/questions.js";
import { boundedInt, channelRefSchema } from "./schema.js";
import type { ToolDefinition, ToolDeps } from "./registry.js";

const schema = z.strictObject({
  channels: z
    .array(channelRefSchema({ name: "each channel" }))
    .min(1, { error: "channels must hold 1 to 5 channels" })
    .max(5, { error: "channels must hold 1 to 5 channels" })
    .describe('One to five allowlisted channels to scan, each an id or a name. Example: ["support-questions"].'),
  window_hours: boundedInt({
    name: "window_hours",
    min: 1,
    max: 168,
    def: 72,
    describe: "How far back to look for questions, in hours. Default 72. Use 168 for a week.",
  }),
  min_age_minutes: boundedInt({
    name: "min_age_minutes",
    min: 0,
    max: 1440,
    def: 60,
    describe: "Ignore questions newer than this, so people have time to answer. Default 60.",
  }),
});

const CAVEATS = [
  "Detection is heuristic: some items may not be questions, and some answers may be missed.",
  "Replies are checked only up to the time of this call.",
];

export const UNANSWERED_TOOL = "discord_find_unanswered_questions";

export function unansweredTool({ ctx }: ToolDeps): ToolDefinition<typeof schema> {
  return {
    name: UNANSWERED_TOOL,
    description: `Find messages in one or more allowed channels that look like questions and have no reply from another member within 48 hours. Detection is a text heuristic (a question mark, or a question word in English or Spanish), so treat the list as candidates to review, not as exact. Returns oldest first, at most 50 items, each with an excerpt. Looks back window_hours (default 72) and ignores questions newer than min_age_minutes (default 60). Replies are checked only up to now, so a recent question may still get an answer. Use it for a list of open questions; use discord_get_recent_messages to read a whole conversation. Example: discord_find_unanswered_questions({"channels": ["support-questions"], "window_hours": 168})`,
    inputSchema: schema,
    async handle(input) {
      const result = await findUnansweredQuestions(ctx, {
        channels: input.channels,
        windowHours: input.window_hours,
        minAgeMinutes: input.min_age_minutes,
      });
      const labels = labelAuthors(result.messages);
      const nowMs = result.window.toMs;
      const span = windowJson(result.window, result.coveredFromMs);

      const items = result.items.map((item) => {
        const text = excerpt(item.message.content);
        return {
          channel: item.channel.name,
          thread: item.message.threadId,
          message_id: item.message.id,
          created_at: item.message.createdAt,
          age_hours: Math.round(((nowMs - Date.parse(item.message.createdAt)) / HOUR_MS) * 10) / 10,
          asker: labelOf(labels, item.message.authorId),
          match: item.match,
          excerpt: text.text,
          content_truncated: text.truncated,
        };
      });

      const cap = capList(items, {
        itemHint: "Showing the first 50 items, oldest first. Narrow window_hours to see the rest.",
        sizeHint: sizeCapHint("Narrow window_hours to see the rest."),
        budget: result.budget,
        render: (kept) => ({
          method: "heuristic_v1",
          ...span,
          count: kept.length,
          items: kept,
          caveats: CAVEATS,
        }),
      });

      return {
        method: "heuristic_v1",
        ...span,
        count: cap.kept.length,
        items: cap.kept,
        caveats: CAVEATS,
        ...truncationFields(cap.truncation),
      };
    },
  };
}
