// `npm run evals`: plans the run, asks for EVALS_CONFIRM=yes, then runs the selected cases one at a time through the
// Claude Code CLI (the owner's subscription; no API key). See evals/README.md.
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { EVAL_TOOL_NAMES } from "./lib/harness.js";
import { ciGate, confirmGate, crossCheck, estimateUsage, loadCases, parseRepeat, selectCases } from "./lib/plan.js";
import { buildReport, formatSummary, reportFileName } from "./lib/report.js";
import { runCaseSafely, type CaseOutcome } from "./lib/run-case.js";

const out = (text: string): void => {
  process.stdout.write(`${text}\n`);
};

// Compiled layout: <repo>/evals/.build/evals/run.js, next to fake-server.js.
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");

async function main(): Promise<number> {
  const env = process.env;
  const ci = ciGate(env);
  if (!ci.ok) {
    out(ci.reason);
    return 1;
  }

  const all = await loadCases(path.join(repoRoot, "evals", "cases"));
  const problems = crossCheck(all);
  if (problems.length > 0) {
    out(`Case files are invalid:\n${problems.join("\n")}`);
    return 1;
  }
  const { selected, unknown } = selectCases(all, env.EVALS_CASES);
  if (unknown.length > 0) {
    out(`Unknown case ids in EVALS_CASES: ${unknown.join(", ")}`);
    return 1;
  }
  if (selected.length === 0) {
    out("EVALS_CASES selects no case.");
    return 1;
  }
  const repeat = parseRepeat(env.EVALS_REPEAT);
  const model = env.EVALS_MODEL?.trim() || undefined;
  const effort = env.EVALS_EFFORT?.trim() || undefined;
  const usage = estimateUsage(selected, repeat);

  out(`Selected ${selected.length} case(s) x ${repeat} = ${usage.cases} run(s), ${usage.turns} owner turn(s).`);
  out(`Model: ${model ?? "Claude Code default"}${effort ? `, effort ${effort}` : ""}.`);
  out(`Approximate model requests: about ${usage.expectedRequests} (at most ${usage.maxRequests} with the loop guard).`);
  out("Runs use your Claude Code sign-in (subscription usage), not the Anthropic API.");
  const confirm = confirmGate(env);
  if (!confirm.ok) {
    out(confirm.reason);
    return 1;
  }

  const startedAt = new Date().toISOString();
  const outcomes: CaseOutcome[] = [];
  const caseOptions = {
    claudeBin: env.EVALS_CLAUDE_BIN?.trim() || "claude",
    nodePath: process.execPath,
    fakeServerPath: path.join(here, "fake-server.js"),
    toolNames: EVAL_TOOL_NAMES,
    model,
    effort,
    turnTimeoutMs: Number(env.EVALS_TURN_TIMEOUT_MS) > 0 ? Number(env.EVALS_TURN_TIMEOUT_MS) : 300_000,
    keepTmp: env.EVALS_KEEP_TMP === "yes",
    env,
    now: () => Date.now(),
  };
  try {
    for (const { file, caseDef } of selected) {
      for (let r = 0; r < repeat; r++) {
        out(`running ${caseDef.id}${repeat > 1 ? ` (${r + 1}/${repeat})` : ""} ...`);
        // Never throws: a case that cannot run is recorded as errored and the run continues.
        const outcome = await runCaseSafely(file, caseDef, caseOptions);
        outcomes.push(outcome);
        out(`  ${outcome.status}${outcome.reason ? `: ${outcome.reason}` : ""}`);
      }
    }
  } finally {
    // Always write the report for the cases that ran, even if the loop was interrupted.
    await writeReport(outcomes, { startedAt, model, repeat });
  }
  return outcomes.length === selected.length * repeat && outcomes.every((o) => o.status === "pass") ? 0 : 1;
}

async function writeReport(
  outcomes: CaseOutcome[],
  meta: { startedAt: string; model: string | undefined; repeat: number },
): Promise<void> {
  const report = buildReport(outcomes, {
    startedAt: meta.startedAt,
    finishedAt: new Date().toISOString(),
    model: meta.model ?? outcomes.find((o) => o.init?.model)?.init?.model ?? "default",
    repeat: meta.repeat,
  });
  const resultsDir = path.join(repoRoot, "evals", "results");
  await mkdir(resultsDir, { recursive: true });
  const reportPath = path.join(resultsDir, reportFileName(meta.startedAt, report.model));
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  out("");
  out(formatSummary(report));
  out(`Report: ${reportPath}`);
}
main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`evals failed: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  },
);
