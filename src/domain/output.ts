// Output shaping: mention rewriting, excerpts, member labels, size and item caps, and truncation objects.
import type { Message } from "./types.js";

export const EXCERPT_MAX_CHARS = 280;
export const MAX_PAYLOAD_BYTES = 32 * 1024;
export const MAX_ITEMS = 50;
/** Room kept for the envelope (count, window, truncation object) around the items. */
const ENVELOPE_RESERVE_BYTES = 1024;

/** Fetch budget per call (ARCHITECTURE section 5): Discord pages, and wall-clock milliseconds. */
export const MAX_PAGES_PER_CALL = 10;
export const MAX_CALL_MILLIS = 20_000;

export type BudgetReason = "page_budget" | "time_budget";
export type TruncationReason = BudgetReason | "item_cap" | "size_cap";

export interface Truncation {
  reason: TruncationReason;
  /** Present for item and size cuts only. Budget cuts cannot count what was not fetched. */
  omitted?: number;
  hint: string;
}

export const BUDGET_HINTS: Record<BudgetReason, string> = {
  page_budget: `Stopped after ${MAX_PAGES_PER_CALL} Discord pages. Narrow window_days or window_hours, or ask about one channel per call. Report the covered period.`,
  time_budget: `Stopped after ${MAX_CALL_MILLIS / 1000} seconds. Narrow the window or the number of channels, then retry.`,
};

/** The size-cap hint: the fixed 32 KB sentence, then the tool-specific alternative. */
export function sizeCapHint(alternative: string): string {
  return `The result reached the ${MAX_PAYLOAD_BYTES / 1024} KB limit. ${alternative}`;
}

export function budgetTruncation(reason: BudgetReason): Truncation {
  return { reason, hint: BUDGET_HINTS[reason] };
}

/** The `truncated` flag and `truncation` object that list results carry, from one truncation or null. */
export function truncationFields(truncation: Truncation | null): { truncated: boolean; truncation: Truncation | null } {
  return { truncated: truncation !== null, truncation };
}

/** Raw mentions become readable labels before any excerpt is cut (ARCHITECTURE A4). */
export function rewriteMentions(text: string): string {
  return text.replace(/<@&\d+>/g, "@role").replace(/<@!?\d+>/g, "@member").replace(/<#\d+>/g, "#channel");
}

export function excerpt(raw: string): { text: string; truncated: boolean } {
  const text = rewriteMentions(raw);
  if (text.length <= EXCERPT_MAX_CHARS) {
    return { text, truncated: false };
  }
  const hard = text.slice(0, EXCERPT_MAX_CHARS - 1);
  const space = hard.lastIndexOf(" ");
  const cut = space > EXCERPT_MAX_CHARS / 2 ? hard.slice(0, space) : hard;
  return { text: `${cut.trimEnd()}…`, truncated: true };
}

/**
 * Per-call labels: humans user_1, user_2, ...; bots bot_1, ... Numbered by first appearance in the
 * data passed in. Labels are not stable across calls (ARCHITECTURE A3).
 */
export function labelAuthors(messages: readonly Message[]): Map<string, string> {
  const labels = new Map<string, string>();
  let humans = 0;
  let bots = 0;
  for (const m of messages) {
    if (labels.has(m.authorId)) continue;
    labels.set(m.authorId, m.authorIsBot ? `bot_${++bots}` : `user_${++humans}`);
  }
  return labels;
}

/** The label of one author in a call's labels. Authors missing from the labels read as "user_?". */
export function labelOf(labels: ReadonlyMap<string, string>, authorId: string): string {
  return labels.get(authorId) ?? "user_?";
}

export function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

export interface ListCap<T> {
  kept: T[];
  truncation: Truncation | null;
}

interface ListCapOptions<T> {
  maxItems?: number;
  itemHint: string;
  sizeHint: string;
  /** Set when a fetch budget stopped the work. Takes precedence over item and size cuts in `reason`. */
  budget?: BudgetReason | null;
  /** Serializes a candidate payload, used to measure the size cap. */
  render: (kept: readonly T[]) => unknown;
}

/**
 * Applies the item cap, then the 32 KB size cap, then reports one truncation object.
 * Reason precedence: budget, item cap, size cap (one reason per result, see TOOL_DESIGN 5.2).
 */
export function capList<T>(items: readonly T[], opts: ListCapOptions<T>): ListCap<T> {
  const maxItems = opts.maxItems ?? MAX_ITEMS;
  const afterItems = items.slice(0, maxItems);
  const limit = MAX_PAYLOAD_BYTES - ENVELOPE_RESERVE_BYTES;
  const fits = (count: number): boolean => utf8Bytes(JSON.stringify(opts.render(afterItems.slice(0, count)))) <= limit;

  // The payload grows with the item count, so the largest count that fits is found by binary search.
  let lo = 0;
  let hi = afterItems.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  const kept = afterItems.slice(0, lo);
  const omitted = items.length - kept.length;
  const itemCut = items.length > maxItems;

  if (opts.budget) {
    return { kept, truncation: budgetTruncation(opts.budget) };
  }
  if (itemCut) {
    return { kept, truncation: { reason: "item_cap", omitted, hint: opts.itemHint } };
  }
  if (lo < afterItems.length) {
    return { kept, truncation: { reason: "size_cap", omitted, hint: opts.sizeHint } };
  }
  return { kept, truncation: null };
}
