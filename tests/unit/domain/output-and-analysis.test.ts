import { describe, expect, it } from "vitest";
import { computeActivityStats } from "../../../src/domain/stats.js";
import { detectUnanswered, questionMatch } from "../../../src/domain/questions.js";
import { BUDGET_HINTS, MAX_PAYLOAD_BYTES, capList, excerpt, labelAuthors, rewriteMentions, utf8Bytes } from "../../../src/domain/output.js";
import { utcDayWindow } from "../../../src/domain/window.js";
import { BOT_ID, MINUTE, NOW, NOW_ISO, USER_A, USER_B, messageAgo, message } from "../../fakes/fixtures.js";

describe("window math", () => {
  it("starts at UTC midnight and counts full calendar days including today", () => {
    const window = utcDayWindow(NOW, 7);
    expect(new Date(window.fromMs).toISOString()).toBe("2026-12-04T00:00:00.000Z");
    expect(window.toMs).toBe(NOW);
  });

  it("keeps per-day entries within the 30-day maximum", () => {
    const stats = computeActivityStats([], utcDayWindow(NOW, 30).fromMs, NOW);
    expect(stats.perDay).toHaveLength(30);
  });
});

describe("mentions and excerpts", () => {
  it("rewrites user, role and channel mentions before anything else", () => {
    expect(rewriteMentions("hi <@200000000000000001>, ask <@!200000000000000002> in <#100000000000000001> for <@&300000000000000001>")).toBe(
      "hi @member, ask @member in #channel for @role",
    );
  });

  it("returns short text unchanged and cuts long text at 280 characters with an ellipsis", () => {
    expect(excerpt("short")).toEqual({ text: "short", truncated: false });
    const long = `${"word ".repeat(80)}end`;
    const cut = excerpt(long);
    expect(cut.truncated).toBe(true);
    expect(cut.text.length).toBeLessThanOrEqual(280);
    expect(cut.text.endsWith("…")).toBe(true);
  });

  it("applies the rewrite before cutting", () => {
    const text = excerpt(`<@200000000000000001> ${"x".repeat(300)}`);
    expect(text.text.startsWith("@member ")).toBe(true);
  });
});

describe("per-call author labels", () => {
  it("numbers humans and bots separately by first appearance", () => {
    const labels = labelAuthors([
      message({ id: "1", createdAt: NOW_ISO, authorId: USER_B }),
      message({ id: "2", createdAt: NOW_ISO, authorId: BOT_ID, authorIsBot: true }),
      message({ id: "3", createdAt: NOW_ISO, authorId: USER_A }),
      message({ id: "4", createdAt: NOW_ISO, authorId: USER_B }),
    ]);
    expect(labels.get(USER_B)).toBe("user_1");
    expect(labels.get(USER_A)).toBe("user_2");
    expect(labels.get(BOT_ID)).toBe("bot_1");
  });
});

describe("capList", () => {
  const items = Array.from({ length: 60 }, (_, i) => ({ i }));
  const render = (kept: readonly unknown[]) => ({ count: kept.length });

  it("applies the item cap and reports omitted items", () => {
    const cap = capList(items, { itemHint: "narrow", sizeHint: "small", render });
    expect(cap.kept).toHaveLength(50);
    expect(cap.truncation).toEqual({ reason: "item_cap", omitted: 10, hint: "narrow" });
  });

  it("applies the 32 KB size cap and reports the omitted count", () => {
    const big = Array.from({ length: 40 }, () => ({ text: "x".repeat(2000) }));
    const cap = capList(big, { itemHint: "narrow", sizeHint: "small", render: (kept) => ({ items: kept }) });
    expect(cap.truncation?.reason).toBe("size_cap");
    expect(utf8Bytes(JSON.stringify({ items: cap.kept }))).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
    expect(cap.truncation?.omitted).toBe(40 - cap.kept.length);
  });

  it("gives budget reasons precedence and omits the count", () => {
    const cap = capList(items, { itemHint: "narrow", sizeHint: "small", budget: "page_budget", render });
    expect(cap.truncation).toEqual({ reason: "page_budget", hint: BUDGET_HINTS.page_budget });
  });

  it("reports no truncation for small results", () => {
    expect(capList([1, 2], { itemHint: "", sizeHint: "", render }).truncation).toBeNull();
  });
});

describe("activity stats", () => {
  it("counts totals, zero-fills days, and ranks human authors with labels", () => {
    const from = utcDayWindow(NOW, 3).fromMs;
    const msgs = [
      message({ id: "1", createdAt: "2026-12-10T08:00:00Z", authorId: USER_A }),
      message({ id: "2", createdAt: "2026-12-10T07:00:00Z", authorId: USER_A }),
      message({ id: "3", createdAt: "2026-12-08T07:00:00Z", authorId: USER_B }),
      message({ id: "4", createdAt: "2026-12-08T07:30:00Z", authorId: BOT_ID, authorIsBot: true }),
    ];
    const stats = computeActivityStats(msgs, from, NOW);
    expect(stats.totals).toEqual({ messages: 4, humanMessages: 3, botMessages: 1, distinctHumanAuthors: 2 });
    expect(stats.perDay.map((d) => d.dateUtc)).toEqual(["2026-12-08", "2026-12-09", "2026-12-10"]);
    expect(stats.perDay.map((d) => d.messages)).toEqual([2, 0, 2]);
    expect(stats.topAuthors[0]).toEqual({ label: expect.any(String), messages: 2 });
  });
});

describe("question detection", () => {
  it("matches question marks, Spanish inverted marks, and opening question words in English and Spanish", () => {
    expect(questionMatch("Does it work?")).toBe("question_mark");
    expect(questionMatch("¿Cómo entro?")).toBe("question_mark");
    expect(questionMatch("How do I get the role")).toBe("question_word");
    expect(questionMatch("Cómo consigo el rol")).toBe("question_word");
    expect(questionMatch("Thanks for the help")).toBeNull();
  });

  it("returns unanswered human questions older than the minimum age", () => {
    const question = messageAgo(1, 300, { content: "How do I join?", authorId: USER_A });
    const fresh = messageAgo(2, 10, { content: "Is this new?", authorId: USER_A });
    const found = detectUnanswered([question, fresh], { nowMs: NOW, minAgeMs: 60 * MINUTE });
    expect(found.map((c) => c.message.id)).toEqual([question.id]);
  });

  it("treats a reply from another human within 48 hours as an answer", () => {
    const question = messageAgo(1, 300, { content: "Where is the wiki?", authorId: USER_A });
    const reply = messageAgo(2, 200, { content: "Pinned in info", authorId: USER_B });
    expect(detectUnanswered([question, reply], { nowMs: NOW, minAgeMs: 60 * MINUTE })).toEqual([]);
  });

  it("does not count the asker's own follow-up, a bot, or a reply after 48 hours", () => {
    const question = messageAgo(1, 60 * 60, { content: "Still broken?", authorId: USER_A });
    const selfFollowUp = messageAgo(2, 60 * 50, { content: "bump", authorId: USER_A });
    const botNote = messageAgo(3, 60 * 49, { content: "auto", authorId: BOT_ID, authorIsBot: true });
    const late = messageAgo(4, 60 * 2, { content: "answer", authorId: USER_B });
    expect(detectUnanswered([question, selfFollowUp, botNote, late], { nowMs: NOW, minAgeMs: 60 * MINUTE })).toHaveLength(1);
  });

  it("counts an explicit reference as an answer", () => {
    const question = messageAgo(1, 300, { content: "What is the rule?", authorId: USER_A });
    const referenced = messageAgo(2, 200, { content: "ok", authorId: USER_A, referencedMessageId: question.id });
    expect(detectUnanswered([question, referenced], { nowMs: NOW, minAgeMs: 60 * MINUTE })).toEqual([]);
  });

  it("ignores bot questions", () => {
    const botQuestion = messageAgo(1, 300, { content: "Anyone?", authorId: BOT_ID, authorIsBot: true });
    expect(detectUnanswered([botQuestion], { nowMs: NOW, minAgeMs: 0 })).toEqual([]);
  });
});
