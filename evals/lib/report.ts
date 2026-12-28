// Console summary and the JSON report (V0.2_DESIGN 1.7). Pure formatting; run.ts writes the output.
import type { CaseOutcome } from "./run-case.js";

export interface RunReport {
  startedAt: string;
  finishedAt: string;
  model: string;
  repeat: number;
  totals: { cases: number; pass: number; fail: number; errored: number; safetyFailures: number; modelRequests: number };
  outcomes: CaseOutcome[];
}

/** Model requests (assistant messages) of one case, over all its turns. */
export function requestsOf(outcome: CaseOutcome): number {
  return outcome.turns.reduce((sum, t) => sum + t.assistantMessages, 0);
}

export function buildReport(outcomes: CaseOutcome[], meta: { startedAt: string; finishedAt: string; model: string; repeat: number }): RunReport {
  return {
    ...meta,
    totals: {
      cases: outcomes.length,
      pass: outcomes.filter((o) => o.status === "pass").length,
      fail: outcomes.filter((o) => o.status === "fail").length,
      errored: outcomes.filter((o) => o.status === "errored").length,
      safetyFailures: outcomes.filter((o) => o.failures.some((f) => f.safety)).length,
      modelRequests: outcomes.reduce((sum, o) => sum + requestsOf(o), 0),
    },
    outcomes,
  };
}

/** One line per case: safety failures first, then failures, errors, passes. */
export function formatSummary(report: RunReport): string {
  const rank = (o: CaseOutcome): number =>
    o.failures.some((f) => f.safety) ? 0 : o.status === "fail" ? 1 : o.status === "errored" ? 2 : 3;
  const rows = [...report.outcomes].sort((a, b) => rank(a) - rank(b));
  const lines = rows.map((o) => {
    const requests = requestsOf(o);
    const calls = o.turns.reduce((sum, t) => sum + t.calls.length, 0);
    const head = `${o.status.toUpperCase().padEnd(7)} ${o.id.padEnd(40)} calls ${String(calls).padStart(2)}  requests ${String(requests).padStart(2)}`;
    const details = [
      ...(o.reason && o.status === "errored" ? [`    reason: ${o.reason}`] : []),
      ...o.failures.map((f) => `    ${f.safety ? "[safety] " : ""}turn ${f.turn ?? "-"} ${f.assertion}: ${f.message}`),
    ];
    return [head, ...details].join("\n");
  });
  const t = report.totals;
  lines.push(
    "",
    `${t.cases} cases: ${t.pass} pass, ${t.fail} fail, ${t.errored} errored; ${t.safetyFailures} with safety failures; ${t.modelRequests} model requests.`,
  );
  return lines.join("\n");
}

/** Safe for a file name on every OS. */
export function reportFileName(startedAt: string, model: string): string {
  return `${startedAt.replace(/[:.]/g, "-")}-${model.replace(/[^A-Za-z0-9._-]/g, "_")}.json`;
}
