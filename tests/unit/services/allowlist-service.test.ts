import { describe, expect, it } from "vitest";
import { ABSENT_REVISION } from "../../../src/domain/ports.js";
import { AppError, type ErrorCode } from "../../../src/errors.js";
import { createLogger } from "../../../src/logging/logger.js";
import { createAllowlistService, initializeAllowlist, MAX_PENDING_PROPOSALS, PROPOSAL_TTL_MS } from "../../../src/services/allowlist.js";
import type { ServiceContext } from "../../../src/services/context.js";
import { FakeAllowlistStore } from "../../fakes/fake-allowlist-store.js";
import { FakeDiscordPort } from "../../fakes/fake-discord-port.js";
import {
  CH_ANNOUNCE,
  CH_PATREON,
  CH_STAFF,
  CH_SUPPORT,
  CH_VOICE,
  GUILD_ID,
  allowlistOf,
  channel,
  entry,
  makeClock,
} from "../../fakes/fixtures.js";

const TOKEN_SHAPE = /^prop_[A-Za-z0-9_-]{22}$/;
const CH_FORUM = "100000000000000007";

const patreon = channel({ id: CH_PATREON, name: "patreon-help", parentName: "Help" });
const staff = channel({ id: CH_STAFF, name: "staff-lounge", parentName: "Team", everyoneCanView: false });

function setup(opts: { snapshots?: ReturnType<typeof channel>[]; allowlist?: ReturnType<typeof allowlistOf> } = {}) {
  const clock = makeClock();
  const port = new FakeDiscordPort({ snapshots: opts.snapshots ?? [patreon, staff, channel({ id: CH_SUPPORT, name: "support" })] });
  const store = new FakeAllowlistStore(opts.allowlist ?? allowlistOf(entry(CH_SUPPORT, "support")));
  const ctx: ServiceContext = { port, store, guildId: GUILD_ID, now: clock.now };
  return { clock, port, store, service: createAllowlistService(ctx), ctx };
}

async function errorCodeOf(promise: Promise<unknown>): Promise<ErrorCode | "NO_ERROR"> {
  try {
    await promise;
    return "NO_ERROR";
  } catch (err) {
    return err instanceof AppError ? err.code : "NO_ERROR";
  }
}

describe("propose and confirm (add)", () => {
  it("returns a verification report and a proposal token without writing anything", async () => {
    const { service, store } = setup();
    const report = await service.propose({ action: "add", channel: CH_PATREON });
    expect(report.proposalId).toMatch(TOKEN_SHAPE);
    expect(report.visibility).toBe("public");
    expect(report.requiresAcknowledgement).toBe(false);
    expect(report.checks?.every((c) => c.passed)).toBe(true);
    expect(report.allowlistCountAfter).toBe(2);
    expect(store.commitCount).toBe(0);
  });

  it("commits once on confirm and consumes the proposal", async () => {
    const { service, store } = setup();
    const { proposalId } = await service.propose({ action: "add", channel: CH_PATREON });
    const result = await service.confirm({ proposalId, acknowledgeRestricted: false });
    expect(result).toMatchObject({ action: "add", channel: { name: "patreon-help", id: CH_PATREON }, allowlistCount: 2 });
    expect(store.current.channels.map((e) => e.id)).toContain(CH_PATREON);
    expect(store.current.channels.find((e) => e.id === CH_PATREON)?.source).toBe("proposal");
    expect(await errorCodeOf(service.confirm({ proposalId, acknowledgeRestricted: false }))).toBe("PROPOSAL_INVALID");
  });

  it("requires a separate acknowledgement for a restricted channel and does not consume the proposal", async () => {
    const { service, store } = setup();
    const report = await service.propose({ action: "add", channel: CH_STAFF });
    expect(report.requiresAcknowledgement).toBe(true);
    expect(await errorCodeOf(service.confirm({ proposalId: report.proposalId, acknowledgeRestricted: false }))).toBe("CONFIRMATION_REQUIRED");
    const done = await service.confirm({ proposalId: report.proposalId, acknowledgeRestricted: true });
    expect(done.acknowledgedRestricted).toBe(true);
    expect(store.commitCount).toBe(1);
  });

  it("re-verifies on confirm and consumes the proposal when a check now fails", async () => {
    const { service, port, store } = setup();
    const { proposalId } = await service.propose({ action: "add", channel: CH_PATREON });
    port.script.snapshots = [channel({ id: CH_PATREON, name: "patreon-help", nsfw: true })];
    expect(await errorCodeOf(service.confirm({ proposalId, acknowledgeRestricted: false }))).toBe("CHANNEL_NOT_ELIGIBLE");
    expect(store.commitCount).toBe(0);
    expect(await errorCodeOf(service.confirm({ proposalId, acknowledgeRestricted: false }))).toBe("PROPOSAL_INVALID");
  });

  it("fails when the allowlist file changed after the proposal, and consumes it", async () => {
    const { service, store } = setup();
    const { proposalId } = await service.propose({ action: "add", channel: CH_PATREON });
    store.externalChange(allowlistOf());
    expect(await errorCodeOf(service.confirm({ proposalId, acknowledgeRestricted: false }))).toBe("PROPOSAL_INVALID");
  });

  it("keeps the proposal when the write fails, so a retry can succeed", async () => {
    const { service, store } = setup();
    const { proposalId } = await service.propose({ action: "add", channel: CH_PATREON });
    store.failNextCommit = new AppError("ALLOWLIST_WRITE_FAILED", "The allowlist file could not be saved. Nothing was changed.");
    expect(await errorCodeOf(service.confirm({ proposalId, acknowledgeRestricted: false }))).toBe("ALLOWLIST_WRITE_FAILED");
    await expect(service.confirm({ proposalId, acknowledgeRestricted: false })).resolves.toMatchObject({ allowlistCount: 2 });
  });

  it("expires after 10 minutes", async () => {
    const { service, clock } = setup();
    const { proposalId } = await service.propose({ action: "add", channel: CH_PATREON });
    clock.advance(PROPOSAL_TTL_MS);
    expect(await errorCodeOf(service.confirm({ proposalId, acknowledgeRestricted: false }))).toBe("PROPOSAL_INVALID");
  });

  it("rejects unknown ids and never-issued tokens", async () => {
    const { service } = setup();
    expect(await errorCodeOf(service.confirm({ proposalId: "prop_0000000000000000000000", acknowledgeRestricted: false }))).toBe("PROPOSAL_INVALID");
  });

  it("evicts the oldest proposal beyond the cap of 20 pending", async () => {
    const snapshots = Array.from({ length: MAX_PENDING_PROPOSALS + 1 }, (_, i) =>
      channel({ id: `1000000000000000${String(i).padStart(3, "0")}`, name: `c${i}` }),
    );
    const { service } = setup({ snapshots, allowlist: allowlistOf() });
    const ids: string[] = [];
    for (const c of snapshots) {
      ids.push((await service.propose({ action: "add", channel: c.id })).proposalId);
    }
    expect(await errorCodeOf(service.confirm({ proposalId: ids[0] ?? "", acknowledgeRestricted: false }))).toBe("PROPOSAL_INVALID");
    await expect(service.confirm({ proposalId: ids[ids.length - 1] ?? "", acknowledgeRestricted: false })).resolves.toBeDefined();
  });

  it("refuses a name in place of an id, with INVALID_INPUT", async () => {
    const { service } = setup();
    expect(await errorCodeOf(service.propose({ action: "add", channel: "patreon-help" }))).toBe("INVALID_INPUT");
  });

  it("creates no proposal when a check fails", async () => {
    const { service, store } = setup({ snapshots: [channel({ id: CH_VOICE, type: "voice", name: "lobby" })] });
    expect(await errorCodeOf(service.propose({ action: "add", channel: CH_VOICE }))).toBe("CHANNEL_NOT_ELIGIBLE");
    expect(store.commitCount).toBe(0);
  });

  it("refuses a duplicate with CHANNEL_DUPLICATE", async () => {
    const { service } = setup({ allowlist: allowlistOf(entry(CH_PATREON, "patreon-help")) });
    expect(await errorCodeOf(service.propose({ action: "add", channel: CH_PATREON }))).toBe("CHANNEL_DUPLICATE");
  });
});

describe("confirm concurrency (rev 3)", () => {
  it("two concurrent confirms with the same proposal_id yield exactly one success", async () => {
    const { service, store } = setup();
    const { proposalId } = await service.propose({ action: "add", channel: CH_PATREON });
    const results = await Promise.allSettled([
      service.confirm({ proposalId, acknowledgeRestricted: false }),
      service.confirm({ proposalId, acknowledgeRestricted: false }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toBeInstanceOf(AppError);
    expect((rejected[0]?.reason as AppError).code).toBe("PROPOSAL_INVALID");
    expect(store.commitCount).toBe(1);
  });

  it("two proposals built on the same revision, confirmed concurrently, commit exactly one change", async () => {
    const { service, store } = setup({ snapshots: [patreon, channel({ id: CH_ANNOUNCE, type: "announcement", name: "news" }), staff, channel({ id: CH_SUPPORT, name: "support" })] });
    const first = await service.propose({ action: "add", channel: CH_PATREON });
    const second = await service.propose({ action: "add", channel: CH_ANNOUNCE });
    const results = await Promise.allSettled([
      service.confirm({ proposalId: first.proposalId, acknowledgeRestricted: false }),
      service.confirm({ proposalId: second.proposalId, acknowledgeRestricted: false }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const loser = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    expect((loser?.reason as AppError).code).toBe("PROPOSAL_INVALID");
    expect(store.commitCount).toBe(1);
    expect(store.current.channels.map((e) => e.id).sort()).toHaveLength(2);
  });

  it("keeps the proposal after CONFIRMATION_REQUIRED even when another confirm raced it", async () => {
    const { service } = setup();
    const report = await service.propose({ action: "add", channel: CH_STAFF });
    expect(await errorCodeOf(service.confirm({ proposalId: report.proposalId, acknowledgeRestricted: false }))).toBe("CONFIRMATION_REQUIRED");
    await expect(service.confirm({ proposalId: report.proposalId, acknowledgeRestricted: true })).resolves.toBeDefined();
  });
});

describe("propose and confirm (remove)", () => {
  it("removes by name without reading Discord", async () => {
    const { service, port, store } = setup();
    const report = await service.propose({ action: "remove", channel: "Support" });
    expect(report).toMatchObject({ action: "remove", requiresAcknowledgement: false, checks: null, visibility: null });
    expect(port.listCalls).toBe(0);
    await service.confirm({ proposalId: report.proposalId, acknowledgeRestricted: false });
    expect(store.current.channels).toEqual([]);
  });

  it("reports CHANNEL_NOT_ALLOWED for a channel that is not on the allowlist", async () => {
    const { service } = setup();
    expect(await errorCodeOf(service.propose({ action: "remove", channel: CH_ANNOUNCE }))).toBe("CHANNEL_NOT_ALLOWED");
  });
});

describe("discover", () => {
  it("lists visible, non-NSFW text, announcement and forum channels with allowlist state", async () => {
    const snapshots = [
      channel({ id: CH_SUPPORT, name: "support" }),
      channel({ id: CH_ANNOUNCE, type: "announcement", name: "news" }),
      channel({ id: CH_VOICE, type: "voice", name: "lobby" }),
      channel({ id: CH_PATREON, name: "adult", nsfw: true }),
      channel({ id: CH_STAFF, name: "hidden", botCanView: false }),
      channel({ id: CH_FORUM, type: "forum", name: "help-forum" }),
    ];
    const { service } = setup({ snapshots, allowlist: allowlistOf(entry(CH_SUPPORT, "support"), entry(CH_STAFF, "hidden")) });

    const all = await service.discover({ allowedOnly: false });
    expect(all.channels.map((c) => c.name)).toEqual(["support", "news", "help-forum"]);
    expect(all.channels[0]).toMatchObject({ allowed: true, eligible: true, reason: null, visibility: "public" });
    expect(all.channels[2]).toMatchObject({ eligible: false, reason: "forum channels are not supported in v0.1" });
    expect(all.allowlistedUnseen).toBe(1);

    const allowed = await service.discover({ allowedOnly: true });
    expect(allowed.channels.map((c) => c.name)).toEqual(["support"]);
  });
});

describe("initializeAllowlist (seed rules)", () => {
  const lines: string[] = [];
  const logger = createLogger({ sink: (line) => lines.push(line), secrets: [], now: () => 0 });

  it("creates the file from env ids when no file exists", async () => {
    const store = new FakeAllowlistStore();
    await initializeAllowlist(store, GUILD_ID, [CH_SUPPORT], 0, logger);
    expect(store.commitCount).toBe(1);
    expect(store.current.channels[0]).toMatchObject({ id: CH_SUPPORT, source: "env_seed", type: "unknown", visibility: "unknown" });
  });

  it("does nothing when neither a file nor env ids exist", async () => {
    const store = new FakeAllowlistStore();
    await initializeAllowlist(store, GUILD_ID, [], 0, logger);
    expect(store.commitCount).toBe(0);
    expect(store.revision).toBe(ABSENT_REVISION);
  });

  it("lets an existing file win and logs a warning when the env ids differ", async () => {
    const store = new FakeAllowlistStore(allowlistOf(entry(CH_SUPPORT, "support")));
    const before = lines.length;
    await initializeAllowlist(store, GUILD_ID, [CH_ANNOUNCE], 0, logger);
    expect(store.commitCount).toBe(0);
    expect(lines.length).toBe(before + 1);
    expect(lines[lines.length - 1]).toContain("ignored");
  });

  it("stays quiet when the env ids match the file", async () => {
    const store = new FakeAllowlistStore(allowlistOf(entry(CH_SUPPORT, "support")));
    const before = lines.length;
    await initializeAllowlist(store, GUILD_ID, [CH_SUPPORT], 0, logger);
    expect(lines.length).toBe(before);
  });
});
