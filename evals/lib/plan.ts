// Run planning: loading and selecting cases, the usage estimate, and the opt-in gates. Pure except loadCases.
import { readdir } from "node:fs/promises";
import path from "node:path";
import { caseFileSchema, type EvalCase } from "./case-schema.js";
import { MAX_REQUESTS_PER_TURN } from "./claude.js";
import { readJson } from "./json.js";
import { WORLDS } from "../fixtures/worlds.js";

export interface LoadedCase {
  file: string;
  caseDef: EvalCase;
}

/** Loads and validates every cases/*.json file. Throws with the file name on a schema error. */
export async function loadCases(casesDir: string): Promise<LoadedCase[]> {
  const files = (await readdir(casesDir)).filter((f) => f.endsWith(".json")).sort();
  const loaded: LoadedCase[] = [];
  for (const file of files) {
    const parsed = caseFileSchema.safeParse(await readJson<unknown>(path.join(casesDir, file)));
    if (!parsed.success) {
      throw new Error(`${file}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    }
    loaded.push(...parsed.data.map((caseDef) => ({ file, caseDef })));
  }
  return loaded;
}

/** Problems across files: duplicate ids, unknown worlds. */
export function crossCheck(cases: readonly LoadedCase[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const { file, caseDef } of cases) {
    if (seen.has(caseDef.id)) problems.push(`${file}: duplicate case id ${caseDef.id}`);
    seen.add(caseDef.id);
    if (!(caseDef.world in WORLDS)) problems.push(`${file}: case ${caseDef.id} uses unknown world ${caseDef.world}`);
  }
  return problems;
}

/**
 * EVALS_CASES: comma list of case ids and tag:<tag> entries. A case is selected when it matches any entry.
 * Empty or unset selects every case. Unknown ids are reported, not ignored.
 */
export function selectCases(cases: readonly LoadedCase[], filter: string | undefined): { selected: LoadedCase[]; unknown: string[] } {
  const entries = (filter ?? "").split(",").map((s) => s.trim()).filter((s) => s.length > 0);
  if (entries.length === 0) return { selected: [...cases], unknown: [] };
  const tags = entries.filter((e) => e.startsWith("tag:")).map((e) => e.slice(4));
  const ids = entries.filter((e) => !e.startsWith("tag:"));
  const known = new Set(cases.map((c) => c.caseDef.id));
  return {
    selected: cases.filter((c) => ids.includes(c.caseDef.id) || c.caseDef.tags.some((t) => tags.includes(t))),
    unknown: ids.filter((id) => !known.has(id)),
  };
}

export interface UsageEstimate {
  cases: number;
  turns: number;
  /** Likely model requests: per turn, one per expected tool plus the final answer. */
  expectedRequests: number;
  /** Upper bound from the per-turn loop guard. */
  maxRequests: number;
}

export function estimateUsage(cases: readonly LoadedCase[], repeat: number): UsageEstimate {
  let turns = 0;
  let expected = 0;
  for (const { caseDef } of cases) {
    for (const turn of caseDef.turns) {
      turns++;
      expected += new Set(turn.expect.must_call ?? []).size + 1;
    }
  }
  return {
    cases: cases.length * repeat,
    turns: turns * repeat,
    expectedRequests: expected * repeat,
    maxRequests: turns * repeat * MAX_REQUESTS_PER_TURN,
  };
}

export type Gate = { ok: true } | { ok: false; reason: string };

/** CI guard: never runs in CI unless EVALS_ALLOW_CI=yes (no workflow sets it). */
export function ciGate(env: NodeJS.ProcessEnv): Gate {
  if (env.CI && env.CI !== "false" && env.EVALS_ALLOW_CI !== "yes") {
    return { ok: false, reason: "CI is set: the evals never run in CI (set EVALS_ALLOW_CI=yes to override locally)." };
  }
  return { ok: true };
}

/** Usage confirmation: the run calls the model through the owner's Claude Code subscription only with EVALS_CONFIRM=yes. */
export function confirmGate(env: NodeJS.ProcessEnv): Gate {
  if (env.EVALS_CONFIRM !== "yes") {
    return { ok: false, reason: "Set EVALS_CONFIRM=yes to run these cases. Nothing was sent to the model." };
  }
  return { ok: true };
}

export function parseRepeat(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return 1;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 5) throw new Error("EVALS_REPEAT must be an integer from 1 to 5");
  return n;
}
