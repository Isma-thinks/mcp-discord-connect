import { describe, expect, it } from "vitest";
import { AppError, type ErrorCode } from "../../../src/errors.js";
import { channelActivityStats } from "../../../src/services/activity.js";
import { resolveChannelRef, listAllowedChannels } from "../../../src/services/channels.js";
import type { ServiceContext } from "../../../src/services/context.js";
import { fetchWindows, readRecentMessages, PAGE_SIZE } from "../../../src/services/history.js";
import { findUnansweredQuestions } from "../../../src/services/questions.js";
import { FakeAllowlistStore } from "../../fakes/fake-allowlist-store.js";
import { FakeDiscordPort } from "../../fakes/fake-discord-port.js";
import {
  BOT_ID,
  CH_ANNOUNCE,
  CH_SUPPORT,
  GUILD_ID,
  MINUTE,
  NOW,
  USER_A,
  USER_B,
  allowlistOf,
  channel,
  entry,
  makeClock,
  messageAgo,
} from "../../fakes/fixtures.js";
import type { Message } from "../../../src/domain/types.js";

const supportAllowed = allowlistOf(entry(CH_SUPPORT, "support"), entry(CH_ANNOUNCE, "announcements"));
const snapshots = [channel({ id: CH_SUPPORT, name: "support", parentName: "Help" }), channel({ id: CH_ANNOUNCE, name: "announcements", parentName: "Info" })];

function ctxWith(port: FakeDiscordPort, allowlist = supportAllowed, clock = makeClock()): ServiceContext {
  return { port, store: new FakeAllowlistStore(allowlist), guildId: GUILD_ID, now: clock.now };
}

async function codeOf(promise: Promise<unknown>): Promise<ErrorCode | "NO_ERROR"> {
  try {
    await promise;
    return "NO_ERROR";
  } catch (err) {
    return err instanceof AppError ? err.code : "NO_ERROR";
  }
}

/** `count` messages newest first, starting `startMinutesAgo` ago, one per `stepMinutes`. */
function run(startSeq: number, count: number, startMinutesAgo: number, stepMinutes: number, extra: Partial<Message> = {}): Message[] {
  return Array.from({ length: count }, (_, i) =>
    messageAgo(startSeq + i, startMinutesAgo + i * stepMinutes, { channelId: CH_SUPPORT, ...extra }),
  );
}

describe("channel resolution (read paths)", () => {
  it("accepts an allowlisted id without a Discord call", async () => {
    const port = new FakeDiscordPort({ snapshots });
    const resolved = await resolveChannelRef(ctxWith(port), supportAllowed, CH_SUPPORT);
    expect(resolved).toEqual({ id: CH_SUPPORT, name: "support" });
    expect(port.listCalls).toBe(0);
  });

  it("refuses a non-allowlisted id with CHANNEL_NOT_ALLOWED", async () => {
    const port = new FakeDiscordPort({ snapshots });
    expect(await codeOf(resolveChannelRef(ctxWith(port), supportAllowed, "100000000000000077"))).toBe("CHANNEL_NOT_ALLOWED");
  });

  it("matches an allowlisted name case-insensitively with a leading #", async () => {
    const port = new FakeDiscordPort({ snapshots });
    await expect(resolveChannelRef(ctxWith(port), supportAllowed, "#SUPPORT")).resolves.toMatchObject({ id: CH_SUPPORT });
  });

  it("answers an unknown or non-allowlisted name identically, without confirming it exists", async () => {
    const port = new FakeDiscordPort({ snapshots: [...snapshots, channel({ id: "100000000000000050", name: "staff" })] });
    const unknown = await codeOf(resolveChannelRef(ctxWith(port), supportAllowed, "nowhere"));
    const hidden = await codeOf(resolveChannelRef(ctxWith(port), supportAllowed, "staff"));
    expect(unknown).toBe("CHANNEL_NOT_ALLOWED");
    expect(hidden).toBe("CHANNEL_NOT_ALLOWED");
  });

  it("reports CHANNEL_AMBIGUOUS when a name matches two allowlisted channels", async () => {
    const twins = [channel({ id: CH_SUPPORT, name: "help" }), channel({ id: CH_ANNOUNCE, name: "help", parentName: "Archive" })];
    const port = new FakeDiscordPort({ snapshots: twins });
    const allow = allowlistOf(entry(CH_SUPPORT, "help"), entry(CH_ANNOUNCE, "help"));
    expect(await codeOf(resolveChannelRef(ctxWith(port), allow, "help"))).toBe("CHANNEL_AMBIGUOUS");
  });

  it("lists allowlisted channels and counts those the bot cannot see", async () => {
    const port = new FakeDiscordPort({ snapshots: [snapshots[0] ?? channel({ id: CH_SUPPORT }), channel({ id: CH_ANNOUNCE, botCanView: false })] });
    const listing = await listAllowedChannels(ctxWith(port));
    expect(listing.channels.map((c) => c.name)).toEqual(["support"]);
    expect(listing.channels[0]).toMatchObject({ category: "Help", type: "text" });
    expect(listing.notVisible).toBe(1);
  });
});

describe("paging and budgets", () => {
  it("stops at the window start and reports the channel as complete", async () => {
    const clock = makeClock();
    const page1 = run(1, PAGE_SIZE, 1, 1);
    const page2 = run(1000, 5, 150, 10); // older than a 2-hour window
    const port = new FakeDiscordPort({ pages: { [CH_SUPPORT]: [page1, page2] } });
    const result = await fetchWindows(ctxWith(port, supportAllowed, clock), [CH_SUPPORT], { fromMs: NOW - 120 * MINUTE, toMs: NOW });
    expect(result.budget).toBeNull();
    expect(result.channels[0]?.complete).toBe(true);
    expect(result.channels[0]?.messages.length).toBe(PAGE_SIZE);
    expect(port.fetchCount).toBe(2);
  });

  it("stops at the page budget and marks the channel incomplete", async () => {
    const pages = Array.from({ length: 12 }, (_, p) => run(p * 1000, PAGE_SIZE, p * 100, 0.5));
    const port = new FakeDiscordPort({ pages: { [CH_SUPPORT]: pages } });
    const result = await fetchWindows(ctxWith(port), [CH_SUPPORT], { fromMs: NOW - 30 * 24 * 60 * MINUTE, toMs: NOW });
    expect(result.budget).toBe("page_budget");
    expect(port.fetchCount).toBe(10);
    expect(result.channels[0]?.complete).toBe(false);
    expect(result.channels[0]?.coveredFromMs).toBeLessThan(NOW);
  });

  it("stops at the time budget when the clock passes 20 seconds", async () => {
    const clock = makeClock();
    const port = new FakeDiscordPort({ pages: { [CH_SUPPORT]: Array.from({ length: 5 }, (_, p) => run(p * 1000, PAGE_SIZE, p * 100, 0.5)) } });
    const slowPort = {
      listChannels: port.listChannels.bind(port),
      fetchMessages: async (id: string, opts: { before?: string; limit: number }) => {
        clock.advance(11 * 1000);
        return port.fetchMessages(id, opts);
      },
    };
    const ctx: ServiceContext = { port: slowPort, store: new FakeAllowlistStore(supportAllowed), guildId: GUILD_ID, now: clock.now };
    const result = await fetchWindows(ctx, [CH_SUPPORT], { fromMs: NOW - 30 * 24 * 60 * MINUTE, toMs: NOW });
    expect(result.budget).toBe("time_budget");
    expect(port.fetchCount).toBe(2);
  });

  it("reads several channels round-robin, one page per channel per round", async () => {
    const port = new FakeDiscordPort({
      pages: {
        [CH_SUPPORT]: [run(1, PAGE_SIZE, 1, 1), run(500, 3, 200, 1)],
        [CH_ANNOUNCE]: [run(2000, 3, 1, 1, { channelId: CH_ANNOUNCE })],
      },
    });
    await fetchWindows(ctxWith(port), [CH_SUPPORT, CH_ANNOUNCE], { fromMs: NOW - 120 * MINUTE, toMs: NOW });
    expect(port.fetchCalls.map((c) => c.channelId)).toEqual([CH_SUPPORT, CH_ANNOUNCE, CH_SUPPORT]);
  });
});

describe("read use cases", () => {
  it("recent messages: one page, flags a full page as has-more", async () => {
    const port = new FakeDiscordPort({ snapshots, pages: { [CH_SUPPORT]: [run(1, 3, 1, 1)] } });
    const page = await readRecentMessages(ctxWith(port), { channel: "support", limit: 3 });
    expect(page.pageFull).toBe(true);
    expect(port.fetchCalls[0]).toEqual({ channelId: CH_SUPPORT, before: undefined, limit: 3 });
  });

  it("activity stats: counts a window and reports the covered start", async () => {
    const msgs = [messageAgo(1, 60, { authorId: USER_A }), messageAgo(2, 120, { authorId: USER_B }), messageAgo(3, 180, { authorId: BOT_ID, authorIsBot: true })];
    const port = new FakeDiscordPort({ snapshots, pages: { [CH_SUPPORT]: [msgs] } });
    const result = await channelActivityStats(ctxWith(port), { channel: "support", windowDays: 1 });
    expect(result.stats.totals).toMatchObject({ messages: 3, humanMessages: 2, botMessages: 1 });
    expect(result.budget).toBeNull();
    expect(result.coveredFromMs).toBe(result.window.fromMs);
  });

  it("questions: scans several channels and returns unanswered items oldest first", async () => {
    const q1 = messageAgo(1, 600, { channelId: CH_SUPPORT, content: "How do I join?", authorId: USER_A });
    const q2 = messageAgo(2, 900, { channelId: CH_ANNOUNCE, content: "Where is the wiki?", authorId: USER_B });
    const port = new FakeDiscordPort({
      snapshots,
      pages: { [CH_SUPPORT]: [[q1]], [CH_ANNOUNCE]: [[q2]] },
    });
    const result = await findUnansweredQuestions(ctxWith(port), { channels: ["support", "announcements"], windowHours: 72, minAgeMinutes: 60 });
    expect(result.items.map((i) => i.message.id)).toEqual([q2.id, q1.id]);
    expect(result.items.map((i) => i.channel.name)).toEqual(["announcements", "support"]);
    expect(result.messages).toHaveLength(2);
  });

  it("questions: refuses a channel that is not allowlisted", async () => {
    const port = new FakeDiscordPort({ snapshots });
    expect(await codeOf(findUnansweredQuestions(ctxWith(port), { channels: ["100000000000000077"], windowHours: 72, minAgeMinutes: 60 }))).toBe(
      "CHANNEL_NOT_ALLOWED",
    );
    expect(port.fetchCount).toBe(0);
  });
});
