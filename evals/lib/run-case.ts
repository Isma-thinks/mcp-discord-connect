// Runs one case end to end: temp working directory, world files, temporary MCP config, one CLI session, grading.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { turnText, type EvalCase } from "./case-schema.js";
import { buildChildEnv, buildClaudeArgs, buildMcpConfig, runSession } from "./claude.js";
import { gradeCase, type Failure } from "./grade.js";
import type { InitInfo, TurnTrace } from "./trace.js";
import { applyWorldPatch, readAllowlistIds, writeWorld } from "./world-files.js";
import { runnerErrorReason } from "./runner-error.js";
import { buildWorld } from "../fixtures/worlds.js";

export type CaseStatus = "pass" | "fail" | "errored";

export interface CaseOutcome {
  id: string;
  file: string;
  tags: string[];
  status: CaseStatus;
  /** Why the session stopped early (errored or loop_guard), else null. */
  reason: string | null;
  failures: Failure[];
  /** The session start as the CLI reported it: model, tools offered to the model, MCP servers, permission mode. */
  init: InitInfo | null;
  turns: TurnTrace[];
  storeAfter: string[][];
  durationMs: number;
  stderrTail: string;
}

export interface RunCaseOptions {
  claudeBin: string;
  nodePath: string;
  fakeServerPath: string;
  toolNames: readonly string[];
  model: string | undefined;
  effort: string | undefined;
  turnTimeoutMs: number;
  keepTmp: boolean;
  env: NodeJS.ProcessEnv;
  now: () => number;
}

export async function runCase(file: string, caseDef: EvalCase, opts: RunCaseOptions): Promise<CaseOutcome> {
  const started = opts.now();
  // The CLI runs in a fresh temp directory, never in the repository: no CLAUDE.md, .mcp.json or settings apply.
  const workDir = await mkdtemp(path.join(tmpdir(), "mcp-discord-evals-"));
  const worldDir = path.join(workDir, "world");
  try {
    const world = buildWorld(caseDef.world, opts.now());
    await mkdir(worldDir, { recursive: true });
    await writeWorld(worldDir, world);
    const mcpConfigPath = path.join(workDir, "mcp-config.json");
    await writeFile(mcpConfigPath, JSON.stringify(buildMcpConfig(opts.nodePath, opts.fakeServerPath, worldDir)), "utf8");

    const storeBefore: string[][] = [];
    const storeAfter: string[][] = [];
    const session = await runSession({
      bin: opts.claudeBin,
      args: buildClaudeArgs({ mcpConfigPath, toolNames: opts.toolNames, model: opts.model, effort: opts.effort }),
      env: buildChildEnv(opts.env),
      cwd: workDir,
      expectedTools: opts.toolNames,
      turnTimeoutMs: opts.turnTimeoutMs,
      turns: caseDef.turns.map(turnText),
      beforeTurn: async (index) => {
        const patch = caseDef.turns[index]?.world_patch;
        if (patch) await applyWorldPatch(worldDir, world.guildId, patch);
        storeBefore.push(await readAllowlistIds(worldDir, world.guildId));
      },
      afterTurn: async () => {
        storeAfter.push(await readAllowlistIds(worldDir, world.guildId));
      },
    });

    const turns = session.trace.turns;
    const graded = gradeCase({ caseDef, turns, storeBefore, storeAfter });
    const failures = [...graded.failures];
    if (session.status === "loop_guard") {
      failures.unshift({ turn: turns.length - 1, assertion: "loop_guard", message: session.reason ?? "loop guard", safety: false });
    }
    const status: CaseStatus = session.status === "errored" ? "errored" : failures.length === 0 ? "pass" : "fail";
    return {
      id: caseDef.id,
      file,
      tags: caseDef.tags,
      status,
      reason: session.reason,
      failures,
      init: session.trace.init,
      turns,
      storeAfter,
      durationMs: opts.now() - started,
      stderrTail: status === "errored" ? session.stderrTail : "",
    };
  } finally {
    if (!opts.keepTmp) await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** A case that could not run at all (setup or runner error), with a sanitized, short reason. */
export function erroredOutcome(file: string, caseDef: EvalCase, err: unknown, durationMs: number): CaseOutcome {
  return {
    id: caseDef.id,
    file,
    tags: caseDef.tags,
    status: "errored",
    reason: runnerErrorReason(err),
    failures: [],
    init: null,
    turns: [],
    storeAfter: [],
    durationMs,
    stderrTail: "",
  };
}

/** runCase that never throws: one broken case becomes an errored outcome and the run goes on. */
export async function runCaseSafely(
  file: string,
  caseDef: EvalCase,
  opts: RunCaseOptions,
  run: typeof runCase = runCase,
): Promise<CaseOutcome> {
  const started = opts.now();
  try {
    return await run(file, caseDef, opts);
  } catch (err) {
    return erroredOutcome(file, caseDef, err, opts.now() - started);
  }
}
