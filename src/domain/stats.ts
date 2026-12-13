// Activity statistics over fetched messages. Counts only, never text.
import { labelAuthors, labelOf } from "./output.js";
import type { Message } from "./types.js";
import { DAY_MS, startOfUtcDay, utcDateKey } from "./window.js";

export interface ActivityStats {
  totals: { messages: number; humanMessages: number; botMessages: number; distinctHumanAuthors: number };
  perDay: { dateUtc: string; messages: number }[];
  topAuthors: { label: string; messages: number }[];
}

const TOP_AUTHORS = 5;

/**
 * `coveredFromMs` is the start of the period the messages actually cover (the window start when the
 * fetch completed, later when a budget stopped it). Per-day entries run from that day to the day of `toMs`.
 */
export function computeActivityStats(messages: readonly Message[], coveredFromMs: number, toMs: number): ActivityStats {
  const labels = labelAuthors(messages);
  const perDayCounts = new Map<string, number>();
  for (let day = startOfUtcDay(coveredFromMs); day <= toMs; day += DAY_MS) {
    perDayCounts.set(utcDateKey(day), 0);
  }

  const perAuthor = new Map<string, number>();
  let humanMessages = 0;
  for (const m of messages) {
    const key = utcDateKey(Date.parse(m.createdAt));
    perDayCounts.set(key, (perDayCounts.get(key) ?? 0) + 1);
    if (!m.authorIsBot) {
      humanMessages++;
      perAuthor.set(m.authorId, (perAuthor.get(m.authorId) ?? 0) + 1);
    }
  }

  const topAuthors = [...perAuthor.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP_AUTHORS)
    .map(([authorId, count]) => ({ label: labelOf(labels, authorId), messages: count }));

  return {
    totals: {
      messages: messages.length,
      humanMessages,
      botMessages: messages.length - humanMessages,
      distinctHumanAuthors: perAuthor.size,
    },
    perDay: [...perDayCounts.entries()].map(([dateUtc, count]) => ({ dateUtc, messages: count })),
    topAuthors,
  };
}
