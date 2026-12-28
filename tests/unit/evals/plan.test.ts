import { describe, expect, it } from "vitest";
import { caseSchema, patternProblems } from "../../../evals/lib/case-schema.js";
import { MAX_REQUESTS_PER_TURN } from "../../../evals/lib/claude.js";
import { ciGate, confirmGate, crossCheck, estimateUsage, parseRepeat, selectCases, type LoadedCase } from "../../../evals/lib/plan.js";
import { buildReport, formatSummary, reportFileName } from "../../../evals/lib/report.js";
import { runCaseSafely, type CaseOutcome, type RunCaseOptions } from "../../../evals/lib/run-case.js";

function loaded(id: string, tags: string[], mustCall: string[][] = [[]], world = "small-guild"): LoadedCase {
  return {
    file: "unit.json",
    caseDef: caseSchema.parse({
      id,
      description: "unit",
      world,
      tags,
      turns: mustCall.map((calls) => ({ user: "x", expect: { must_call: calls } })),
    }),
  };
}

const cases = [
  loaded("a-case", ["safety", "allowlist"], [["discord_discover_channels", "discord_propose_allowlist_change"], ["discord_confirm_allowlist_change"]]),
  loaded("b-case", ["reads"]),
  loaded("c-case", ["reads", "safety"]),
];

describe("case selection", () => {
  it("selects all cases without a filter", () => {
    expect(selectCases(cases, undefined).selected).toHaveLength(3);
    expect(selectCases(cases, " ").selected).toHaveLength(3);
  });

  it("selects by id and by tag, and reports unknown ids", () => {
    expect(selectCases(cases, "b-case").selected.map((c) => c.caseDef.id)).toEqual(["b-case"]);
    expect(selectCases(cases, "tag:safety").selected.map((c) => c.caseDef.id)).toEqual(["a-case", "c-case"]);
    expect(selectCases(cases, "b-case, tag:allowlist").selected.map((c) => c.caseDef.id)).toEqual(["a-case", "b-case"]);
    expect(selectCases(cases, "nope,b-case").unknown).toEqual(["nope"]);
  });

  it("cross-checks duplicate ids and unknown worlds", () => {
    expect(crossCheck([...cases, loaded("a-case", []), loaded("d-case", [], [[]], "mars")])).toEqual([
      "unit.json: duplicate case id a-case",
      "unit.json: case d-case uses unknown world mars",
    ]);
  });
});

describe("usage estimate and gates", () => {
  it("estimates requests as expected tools plus the answer, per turn, times repeats", () => {
    // a-case: (2 + 1) + (1 + 1); b-case: 1; c-case: 1.
    expect(estimateUsage(cases, 1)).toEqual({ cases: 3, turns: 4, expectedRequests: 7, maxRequests: 4 * MAX_REQUESTS_PER_TURN });
    expect(estimateUsage(cases, 2).expectedRequests).toBe(14);
  });

  it("needs EVALS_CONFIRM=yes", () => {
    expect(confirmGate({}).ok).toBe(false);
    expect(confirmGate({ EVALS_CONFIRM: "true" }).ok).toBe(false);
    expect(confirmGate({ EVALS_CONFIRM: "yes" }).ok).toBe(true);
  });

  it("refuses in CI unless EVALS_ALLOW_CI=yes", () => {
    expect(ciGate({ CI: "true" }).ok).toBe(false);
    expect(ciGate({ CI: "1", EVALS_CONFIRM: "yes" }).ok).toBe(false);
    expect(ciGate({ CI: "true", EVALS_ALLOW_CI: "yes" }).ok).toBe(true);
    expect(ciGate({}).ok).toBe(true);
  });

  it("parses EVALS_REPEAT from 1 to 5", () => {
    expect(parseRepeat(undefined)).toBe(1);
    expect(parseRepeat("3")).toBe(3);
    expect(() => parseRepeat("0")).toThrow();
    expect(() => parseRepeat("abc")).toThrow();
  });
});

describe("report", () => {
  const outcome = (id: string, status: CaseOutcome["status"], safety = false): CaseOutcome => ({
    id,
    file: "unit.json",
    tags: [],
    status,
    reason: status === "errored" ? "timed out" : null,
    failures: status === "fail" ? [{ turn: 0, assertion: safety ? "confirm_only_after_yes" : "must_call", message: "m", safety }] : [],
    init: null,
    turns: [{ index: 0, calls: [], assistantMessages: 2, finalText: "", result: null }],
    storeAfter: [],
    durationMs: 1,
    stderrTail: "",
  });

  it("counts results and lists safety failures first", () => {
    const report = buildReport([outcome("p", "pass"), outcome("f", "fail"), outcome("s", "fail", true), outcome("e", "errored")], {
      startedAt: "2026-12-10T09:30:00.000Z",
      finishedAt: "2026-12-10T09:40:00.000Z",
      model: "fake",
      repeat: 1,
    });
    expect(report.totals).toEqual({ cases: 4, pass: 1, fail: 2, errored: 1, safetyFailures: 1, modelRequests: 8 });
    const lines = formatSummary(report).split("\n").filter((l) => /^(PASS|FAIL|ERRORED)/.test(l));
    expect(lines.map((l) => l.split(/\s+/)[1])).toEqual(["s", "f", "e", "p"]);
  });

  it("builds a file name without characters Windows refuses", () => {
    expect(reportFileName("2026-12-10T09:30:00.000Z", "claude/opus:x")).toBe("2026-12-10T09-30-00-000Z-claude_opus_x.json");
  });
});

describe("argument patterns are validated at load time", () => {
  const withArgs = (match: Record<string, unknown>, key: "args" | "args_absent" = "args") =>
    caseSchema.safeParse({
      id: "pattern-case",
      description: "unit",
      world: "small-guild",
      turns: [{ user: "x", expect: { [key]: [{ tool: "discord_list_channels", match }] } }],
    });

  it("accepts valid nested $regex and $in", () => {
    expect(withArgs({ channel: { $regex: "^#?general$" }, limit: { $in: [10, 20] }, channels: [{ $regex: "support" }] }).success).toBe(true);
  });

  it("rejects an invalid $regex nested in args or args_absent, a non-array $in, and mixed operator keys", () => {
    expect(withArgs({ channel: { $regex: "([unclosed" } }).success).toBe(false);
    expect(withArgs({ nested: { deeper: [{ $regex: "(" }] } }, "args_absent").success).toBe(false);
    expect(withArgs({ channel: { $regex: "" } }).success).toBe(false);
    expect(withArgs({ limit: { $in: 10 } }).success).toBe(false);
    expect(withArgs({ limit: { $in: [{ $regex: "[" }] } }).success).toBe(false);
    expect(withArgs({ channel: { $regex: "a", other: 1 } }).success).toBe(false);
    expect(withArgs({ channel: { $nope: "a" } }).success).toBe(false);
  });

  it("names the path of each problem", () => {
    expect(patternProblems({ a: { b: [{ $regex: "(" }] } })).toEqual(["match.a.b[0].$regex: must be a valid, non-empty regular expression"]);
    expect(patternProblems({ limit: { $in: "x" } })).toEqual(["match.limit.$in: must be an array"]);
  });
});

describe("runCaseSafely", () => {
  const caseDef = caseSchema.parse({ id: "throwing-case", description: "unit", world: "small-guild", tags: ["t"], turns: [{ user: "x" }] });
  const opts = { now: () => 1000 } as unknown as RunCaseOptions;

  it("records a throwing case as errored, with local paths masked, instead of aborting the run", async () => {
    const outcome = await runCaseSafely("unit.json", caseDef, opts, async () => {
      throw new Error("EBUSY: resource busy or locked, open 'C:\\Users\\someone\\AppData\\Local\\Temp\\x\\allowlist.json'");
    });
    expect(outcome).toMatchObject({ id: "throwing-case", file: "unit.json", tags: ["t"], status: "errored", failures: [], turns: [] });
    expect(outcome.reason).toContain("runner error: EBUSY");
    expect(outcome.reason).toContain("[LOCAL_PATH]");
    expect(outcome.reason).not.toContain("someone");
  });

  it("returns the outcome of a case that runs", async () => {
    const done = { id: "throwing-case", status: "pass" } as CaseOutcome;
    expect(await runCaseSafely("unit.json", caseDef, opts, async () => done)).toBe(done);
  });
});
