import { describe, expect, it } from "vitest";
import {
  BUDGET_HINTS,
  budgetTruncation,
  labelOf,
  MAX_CALL_MILLIS,
  MAX_PAGES_PER_CALL,
  sizeCapHint,
  truncationFields,
} from "../../../src/domain/output.js";
import { windowJson } from "../../../src/domain/window.js";
import { CHANNEL_ID_PATTERN, isChannelId } from "../../../src/domain/allowlist.js";
import { PROPOSAL_ID_PATTERN, PROPOSAL_EXPIRY_MINUTES } from "../../../src/services/allowlist.js";

describe("shared output helpers", () => {
  it("keeps the budget hint text and derives its numbers from the fetch budget", () => {
    expect(MAX_PAGES_PER_CALL).toBe(10);
    expect(MAX_CALL_MILLIS).toBe(20_000);
    expect(BUDGET_HINTS.page_budget).toBe(
      "Stopped after 10 Discord pages. Narrow window_days or window_hours, or ask about one channel per call. Report the covered period.",
    );
    expect(BUDGET_HINTS.time_budget).toBe("Stopped after 20 seconds. Narrow the window or the number of channels, then retry.");
    expect(budgetTruncation("time_budget")).toEqual({ reason: "time_budget", hint: BUDGET_HINTS.time_budget });
  });

  it("builds the size-cap hint from the 32 KB limit", () => {
    expect(sizeCapHint("Narrow window_hours to see the rest.")).toBe(
      "The result reached the 32 KB limit. Narrow window_hours to see the rest.",
    );
  });

  it("derives truncated and truncation from one value", () => {
    expect(truncationFields(null)).toEqual({ truncated: false, truncation: null });
    const t = { reason: "item_cap" as const, omitted: 2, hint: "h" };
    expect(truncationFields(t)).toEqual({ truncated: true, truncation: t });
  });

  it("falls back to user_? for an author without a label", () => {
    const labels = new Map([["a", "user_1"]]);
    expect(labelOf(labels, "a")).toBe("user_1");
    expect(labelOf(labels, "zzz")).toBe("user_?");
  });

  it("shapes the shared window fields, with extra keys inside the window object", () => {
    const window = { fromMs: Date.UTC(2026, 0, 1), toMs: Date.UTC(2026, 0, 8) };
    expect(windowJson(window, Date.UTC(2026, 0, 2), { requested_days: 7 })).toEqual({
      window: { from: "2026-01-01T00:00:00.000Z", to: "2026-01-08T00:00:00.000Z", requested_days: 7 },
      covered_from: "2026-01-02T00:00:00.000Z",
    });
  });
});

describe("identifier patterns", () => {
  it("accepts 17 to 20 digit channel ids only", () => {
    expect(CHANNEL_ID_PATTERN.test("100000000000000001")).toBe(true);
    expect(isChannelId("1234567890123456")).toBe(false);
    expect(isChannelId("general")).toBe(false);
  });

  it("matches the proposal id shape and the expiry text", () => {
    expect(PROPOSAL_ID_PATTERN.test(`prop_${"a".repeat(22)}`)).toBe(true);
    expect(PROPOSAL_ID_PATTERN.test(`prop_${"a".repeat(21)}`)).toBe(false);
    expect(PROPOSAL_EXPIRY_MINUTES).toBe(10);
  });
});
