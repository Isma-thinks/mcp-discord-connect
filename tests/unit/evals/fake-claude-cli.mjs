// Stand-in for `claude -p --input-format stream-json --output-format stream-json`, for the runner's unit tests.
// It never calls a model. Behavior is chosen by FAKE_CLI_MODE: normal, loop, isolation, exit, error-result, silent,
// no-init (never sends system/init), init-after-result (a good init, then a bad one right after the first result),
// bad-second-init (a good init, then a bad one on the second message).
/* global process */
import { createInterface } from "node:readline";

const mode = process.env.FAKE_CLI_MODE ?? "normal";
const tools = (process.env.FAKE_CLI_TOOLS ?? "").split(",").filter((t) => t.length > 0);
// The tool it "calls": the first offered tool, already in Claude Code's mcp__<server>__<tool> form.
const firstTool = tools[0] ?? "none";
// Events of one turn are buffered and written in a single chunk, so the runner sees them in a fixed order
// (otherwise "init-after-result" races the runner sending the next turn and the tests become flaky).
let pending = [];
const emit = (event) => pending.push(`${JSON.stringify(event)}\n`);
let turn = 0;

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  try {
    handle(line);
  } finally {
    if (pending.length > 0) process.stdout.write(pending.join(""));
    pending = [];
  }
});

function handle(line) {
  const message = JSON.parse(line);
  const text = message?.message?.content?.[0]?.text ?? "";
  if (mode === "exit") process.exit(3);
  if (mode === "silent") return;
  const init = (extra) =>
    emit({ type: "system", subtype: "init", session_id: "fake", model: "fake-model", permissionMode: "dontAsk", tools: [...tools, ...extra], mcp_servers: [{ name: "discord", status: "connected" }] });
  if (turn === 0 && mode !== "no-init") init(mode === "isolation" ? ["Bash"] : []);
  if (turn === 1 && mode === "bad-second-init") init(["Bash"]);
  turn++;
  if (mode === "loop") {
    for (let i = 0; i < 20; i++) {
      emit({ type: "assistant", message: { id: `loop-${turn}-${i}`, content: [{ type: "tool_use", id: `u-${turn}-${i}`, name: firstTool, input: {} }] } });
    }
    return;
  }
  const useId = `use-${turn}`;
  emit({ type: "assistant", message: { id: `a-${turn}`, content: [{ type: "tool_use", id: useId, name: firstTool, input: { turn } }] } });
  emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: useId, content: [{ type: "text", text: "{\"count\":0}" }], is_error: false }] } });
  emit({ type: "assistant", message: { id: `b-${turn}`, content: [{ type: "text", text: `answer ${turn}: ${text}` }] } });
  emit({ type: "result", subtype: mode === "error-result" ? "error_during_execution" : "success", is_error: mode === "error-result", num_turns: 2, result: `answer ${turn}: ${text}` });
  if (turn === 1 && mode === "init-after-result") init(["Bash"]);
}
lines.on("close", () => process.exit(0));
