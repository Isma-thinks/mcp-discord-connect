import { describe, expect, it } from "vitest";
import {
  ALLOWLIST_CAP,
  applyChange,
  normalizeName,
  resolveRemoval,
  verifyAddition,
} from "../../../src/domain/allowlist.js";
import type { Allowlist } from "../../../src/domain/types.js";
import { CH_ANNOUNCE, CH_PATREON, CH_STAFF, CH_SUPPORT, CH_VOICE, GUILD_ID, NOW, allowlistOf, channel, entry } from "../../fakes/fixtures.js";

const snapshotOf = (...channels: ReturnType<typeof channel>[]) => ({ guildId: GUILD_ID, channels });
const CANDIDATE = CH_PATREON;
const patreon = channel({ id: CANDIDATE, name: "patreon-help", parentName: "Help", everyoneCanView: false });

function failingCheck(snapshot: ReturnType<typeof snapshotOf>, allowlist: Allowlist, id = CANDIDATE) {
  const result = verifyAddition(snapshot, allowlist, id, ALLOWLIST_CAP, NOW);
  return { result, code: result.failure?.code ?? null, check: result.failure?.check ?? null };
}

describe("verifyAddition: each eligibility rule", () => {
  it("passes a public text channel and builds the entry to commit", () => {
    const open = channel({ id: CANDIDATE, name: "Patreon-Help", everyoneCanView: true });
    const result = verifyAddition(snapshotOf(open), allowlistOf(), CANDIDATE, ALLOWLIST_CAP, NOW);
    expect(result.failure).toBeNull();
    expect(result.visibility).toBe("public");
    expect(result.entry).toMatchObject({ id: CANDIDATE, name: "Patreon-Help", type: "text", visibility: "public", source: "proposal" });
    expect(result.entry?.addedAt).toBe("2026-12-10T09:30:00.000Z");
    expect(result.allowlistCountAfter).toBe(1);
  });

  it("classifies a channel hidden from @everyone as restricted", () => {
    const result = verifyAddition(snapshotOf(patreon), allowlistOf(), CANDIDATE, ALLOWLIST_CAP, NOW);
    expect(result.failure).toBeNull();
    expect(result.visibility).toBe("restricted");
  });

  it("accepts announcement channels", () => {
    const result = verifyAddition(snapshotOf(channel({ id: CH_ANNOUNCE, type: "announcement" })), allowlistOf(), CH_ANNOUNCE, ALLOWLIST_CAP, NOW);
    expect(result.failure).toBeNull();
  });

  it("refuses forum channels with CHANNEL_NOT_ELIGIBLE in v0.1 (OQ-5), with a reason", () => {
    const { result, code, check } = failingCheck(snapshotOf(channel({ id: CH_ANNOUNCE, type: "forum", name: "help-forum" })), allowlistOf(), CH_ANNOUNCE);
    expect(code).toBe("CHANNEL_NOT_ELIGIBLE");
    expect(check).toBe("eligible_type");
    expect(result.entry).toBeNull();
    expect(result.failure?.message).toContain("Forum channels are not supported in v0.1");
  });

  it("rejects a malformed id with INVALID_INPUT (check 1)", () => {
    const { code, check } = failingCheck(snapshotOf(patreon), allowlistOf(), "patreon-help");
    expect(code).toBe("INVALID_INPUT");
    expect(check).toBe("id_format");
  });

  it("rejects an id that is not in the configured guild (check 2)", () => {
    const foreign = channel({ id: CANDIDATE, guildId: "999999999999999999" });
    const { code, check } = failingCheck(snapshotOf(foreign), allowlistOf());
    expect(code).toBe("CHANNEL_NOT_FOUND");
    expect(check).toBe("exists_in_guild");
  });

  it("rejects voice, stage, category and thread channels (check 3)", () => {
    for (const type of ["voice", "stage", "category", "thread"] as const) {
      const { result, code } = failingCheck(snapshotOf(channel({ id: CH_VOICE, type })), allowlistOf(), CH_VOICE);
      expect(code, type).toBe("CHANNEL_NOT_ELIGIBLE");
      expect(result.entry, type).toBeNull();
    }
  });

  it("explains that threads are refused and points at the parent", () => {
    const { result } = failingCheck(snapshotOf(channel({ id: CH_VOICE, type: "thread" })), allowlistOf(), CH_VOICE);
    expect(result.failure?.message).toContain("Threads cannot be added");
  });

  it("rejects NSFW channels (check 4)", () => {
    const { code, check } = failingCheck(snapshotOf(channel({ id: CANDIDATE, nsfw: true, name: "adult" })), allowlistOf());
    expect(code).toBe("CHANNEL_NOT_ELIGIBLE");
    expect(check).toBe("not_nsfw");
  });

  it("requires ViewChannel and ReadMessageHistory for the bot (check 5)", () => {
    expect(failingCheck(snapshotOf(channel({ id: CANDIDATE, botCanView: false })), allowlistOf()).check).toBe("bot_permissions");
    expect(failingCheck(snapshotOf(channel({ id: CANDIDATE, botCanReadHistory: false })), allowlistOf()).check).toBe("bot_permissions");
  });

  it("rejects a duplicate id (check 6)", () => {
    const { code, check } = failingCheck(snapshotOf(patreon), allowlistOf(entry(CANDIDATE, "patreon-help")));
    expect(code).toBe("CHANNEL_DUPLICATE");
    expect(check).toBe("not_duplicate");
  });

  it("rejects a name that matches an allowlisted channel, across categories (check 7)", () => {
    const other = channel({ id: CH_SUPPORT, name: "#Patreon-Help", parentName: "Archive" });
    const { code, check } = failingCheck(snapshotOf(patreon, other), allowlistOf(entry(CH_SUPPORT, "patreon-help")));
    expect(code).toBe("CHANNEL_NAME_COLLISION");
    expect(check).toBe("name_unique");
  });

  it("compares names against the live snapshot name when the channel was renamed", () => {
    const renamed = channel({ id: CH_SUPPORT, name: "patreon-help" });
    const { code } = failingCheck(snapshotOf(patreon, renamed), allowlistOf(entry(CH_SUPPORT, "old-name")));
    expect(code).toBe("CHANNEL_NAME_COLLISION");
  });

  it("refuses the 51st entry and accepts the 50th (check 8 boundary)", () => {
    const fill = (n: number) => allowlistOf(...Array.from({ length: n }, (_, i) => entry(String(100000000000000100 + i), `c${i}`)));
    expect(failingCheck(snapshotOf(patreon), fill(49)).result.failure).toBeNull();
    const full = failingCheck(snapshotOf(patreon), fill(50));
    expect(full.code).toBe("ALLOWLIST_FULL");
    expect(full.check).toBe("under_cap");
  });
});

describe("verifyAddition: ordering and reporting", () => {
  it("evaluates and reports every check even when an earlier one fails", () => {
    const result = verifyAddition(snapshotOf(channel({ id: CANDIDATE, nsfw: true, botCanView: false })), allowlistOf(), CANDIDATE, ALLOWLIST_CAP, NOW);
    expect(result.checks.map((c) => c.check)).toEqual([
      "id_format",
      "exists_in_guild",
      "eligible_type",
      "not_nsfw",
      "bot_permissions",
      "not_duplicate",
      "name_unique",
      "under_cap",
    ]);
    expect(result.checks.find((c) => c.check === "not_nsfw")?.passed).toBe(false);
    expect(result.checks.find((c) => c.check === "not_duplicate")?.passed).toBe(true);
  });

  it("reports the first failing check's code, not a later one", () => {
    // Missing channel (check 2) and a full allowlist (check 8): the code must be CHANNEL_NOT_FOUND.
    const full = allowlistOf(...Array.from({ length: 50 }, (_, i) => entry(String(100000000000000100 + i), `c${i}`)));
    expect(failingCheck(snapshotOf(), full).code).toBe("CHANNEL_NOT_FOUND");
  });

  it("returns no entry when any check fails", () => {
    expect(verifyAddition(snapshotOf(channel({ id: CANDIDATE, nsfw: true })), allowlistOf(), CANDIDATE, ALLOWLIST_CAP, NOW).entry).toBeNull();
  });

  it("does not mutate its inputs", () => {
    const allow = allowlistOf(entry(CH_SUPPORT, "support"));
    const snap = snapshotOf(patreon);
    const before = JSON.stringify([allow, snap]);
    verifyAddition(snap, allow, CANDIDATE, ALLOWLIST_CAP, NOW);
    expect(JSON.stringify([allow, snap])).toBe(before);
  });

  it("uses the cap constant from ARCHITECTURE A7", () => {
    expect(ALLOWLIST_CAP).toBe(50);
  });
});

describe("removal and changes", () => {
  const allow = allowlistOf(entry(CH_SUPPORT, "Support"), entry(CH_ANNOUNCE, "announcements"));

  it("resolves a removal by id and by normalized name", () => {
    expect(resolveRemoval(allow, CH_SUPPORT)).toMatchObject({ kind: "found" });
    expect(resolveRemoval(allow, "#ANNOUNCEMENTS")).toMatchObject({ kind: "found" });
    expect(resolveRemoval(allow, "missing")).toEqual({ kind: "absent" });
    expect(resolveRemoval(allow, CH_PATREON)).toEqual({ kind: "absent" });
  });

  it("reports ambiguity when a name matches two entries", () => {
    const twins = allowlistOf(entry(CH_SUPPORT, "help"), entry(CH_STAFF, "Help"));
    expect(resolveRemoval(twins, "help").kind).toBe("ambiguous");
  });

  it("applies add and remove without mutating the input", () => {
    const added = applyChange(allow, { kind: "add", entry: entry(CH_PATREON, "patreon-help") });
    expect(added.channels).toHaveLength(3);
    expect(allow.channels).toHaveLength(2);
    const removed = applyChange(allow, { kind: "remove", id: CH_SUPPORT });
    expect(removed.channels.map((e) => e.id)).toEqual([CH_ANNOUNCE]);
  });

  it("normalizes names: trimmed, lowercase, no leading #", () => {
    expect(normalizeName("  #Patreon-Help ")).toBe("patreon-help");
  });
});
