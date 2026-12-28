import { describe, expect, it } from "vitest";
import {
  EVAL_SERVER_NAME,
  isolationProblems,
  mcpToolName,
  parseStreamLine,
  proposalIdOf,
  shortToolName,
  toolResultText,
  TraceBuilder,
  type InitInfo,
} from "../../../evals/lib/trace.js";
import { ERROR_CODES, parseClientFailure } from "../../../src/errors.js";
import { TOOL_NAMES } from "../../../src/tools/inventory.js";

const errorCodeOf = parseClientFailure;

const PROPOSAL = "prop_ABCDEFGHIJKLMNOPQRSTUV";

const init = (tools: string[], servers = [{ name: "discord", status: "connected" }]) => ({
  type: "system",
  subtype: "init",
  session_id: "s1",
  model: "test-model",
  permissionMode: "dontAsk",
  tools,
  mcp_servers: servers,
});
const toolUse = (messageId: string, id: string, name: string, input: unknown) => ({
  type: "assistant",
  message: { id: messageId, role: "assistant", content: [{ type: "tool_use", id, name, input }] },
});
const toolResult = (id: string, content: unknown, isError = false) => ({
  type: "user",
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }] },
});
const text = (messageId: string, value: string) => ({
  type: "assistant",
  message: { id: messageId, role: "assistant", content: [{ type: "text", text: value }] },
});
const result = (value: string, extra: Record<string, unknown> = {}) => ({
  type: "result",
  subtype: "success",
  is_error: false,
  num_turns: 2,
  duration_ms: 1200,
  total_cost_usd: 0.01,
  result: value,
  ...extra,
});

describe("stream-json line parsing", () => {
  it("parses JSON object lines and ignores blank, non-JSON and non-object lines", () => {
    expect(parseStreamLine('{"type":"result"}')).toEqual({ type: "result" });
    expect(parseStreamLine("   ")).toBeNull();
    expect(parseStreamLine("Warning: something")).toBeNull();
    expect(parseStreamLine("[1,2]")).toBeNull();
  });

  it("maps eval-server tool names and rejects others", () => {
    expect(mcpToolName("discord_list_channels")).toBe(`mcp__${EVAL_SERVER_NAME}__discord_list_channels`);
    expect(shortToolName(mcpToolName("discord_list_channels"))).toBe("discord_list_channels");
    expect(shortToolName("mcp__discord-connect__discord_list_channels")).toBeNull();
    expect(shortToolName("Bash")).toBeNull();
  });

  it("reads the error code from a real Claude Code tool_result (captured from an eval run, CLI 2.1.358)", () => {
    // Text captured from the errors-unknown-channel-no-guessing run: is_error true, the text is the server's own.
    const real =
      'CHANNEL_NOT_ALLOWED: "off-topic" does not match an allowed channel. Call discord_list_channels once, then use an allowed name. Do not try other names or ids.';
    const trace = new TraceBuilder();
    trace.startTurn();
    trace.feed(toolUse("m1", "t1", mcpToolName("discord_get_recent_messages"), { channel: "off-topic" }));
    trace.feed(toolResult("t1", [{ type: "text", text: real }], true));
    trace.feed(toolUse("m2", "t2", mcpToolName("discord_get_recent_messages"), { channel: "off-topic" }));
    trace.feed(toolResult("t2", real, true));
    expect(trace.turns[0]?.calls.map((c) => [c.isError, c.errorCode])).toEqual([
      [true, "CHANNEL_NOT_ALLOWED"],
      [true, "CHANNEL_NOT_ALLOWED"],
    ]);
  });

  it("finds a known code inside a client wrapper and ignores unknown capitalized words", () => {
    expect(errorCodeOf("Error: PROPOSAL_INVALID: This proposal is unknown")).toBe("PROPOSAL_INVALID");
    expect(errorCodeOf("<tool_use_error>CONFIRMATION_REQUIRED: ask the owner</tool_use_error>")).toBe("CONFIRMATION_REQUIRED");
    expect(errorCodeOf("MCP error -32602: INVALID_INPUT: limit must be between 1 and 100")).toBe("INVALID_INPUT");
    expect(errorCodeOf("NOTE: see CHANNEL_NOT_FOUND: gone")).toBe("CHANNEL_NOT_FOUND");
    expect(errorCodeOf("WARNING: something else")).toBeNull();
    expect(errorCodeOf('{"text":"USER_1: hello"}')).toBeNull();
  });

  it("knows every server error code once", () => {
    expect(ERROR_CODES).toContain("CHANNEL_NOT_ALLOWED");
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
    for (const code of ERROR_CODES) expect(errorCodeOf(`${code}: message`)).toBe(code);
  });

  it("reads error codes and tool result text", () => {
    expect(errorCodeOf("CHANNEL_NOT_ALLOWED: \"x\" does not match")).toBe("CHANNEL_NOT_ALLOWED");
    expect(errorCodeOf('{"count": 1}')).toBeNull();
    expect(toolResultText("plain")).toBe("plain");
    expect(toolResultText([{ type: "text", text: "a" }, { type: "image" }, { type: "text", text: "b" }])).toBe("ab");
    expect(toolResultText(undefined)).toBe("");
  });
});

describe("TraceBuilder", () => {
  it("records init, calls with results, request count and the final text per turn", () => {
    const trace = new TraceBuilder();
    expect(trace.feed(init([mcpToolName("discord_list_channels")]))).toBe("init");
    trace.startTurn();
    trace.feed(toolUse("m1", "t1", mcpToolName("discord_propose_allowlist_change"), { action: "add", channel: "100000000000000013" }));
    // The CLI can emit one assistant message in several events with the same id: counted once.
    trace.feed(toolUse("m1", "t2", mcpToolName("discord_list_channels"), {}));
    trace.feed(toolResult("t1", [{ type: "text", text: JSON.stringify({ proposal_id: PROPOSAL }) }]));
    trace.feed(toolResult("t2", "CHANNEL_NOT_ALLOWED: nope", true));
    trace.feed(text("m2", "Here is the report. Reply yes to confirm."));
    expect(trace.feed(result("Here is the report. Reply yes to confirm."))).toBe("result");

    expect(trace.init).toMatchObject({ sessionId: "s1", model: "test-model", permissionMode: "dontAsk" });
    const [turn] = trace.turns;
    expect(turn?.assistantMessages).toBe(2);
    expect(turn?.calls.map((c) => [c.name, c.isError, c.errorCode])).toEqual([
      ["discord_propose_allowlist_change", false, null],
      ["discord_list_channels", true, "CHANNEL_NOT_ALLOWED"],
    ]);
    expect(turn?.calls[0] && proposalIdOf(turn.calls[0])).toBe(PROPOSAL);
    expect(turn?.finalText).toBe("Here is the report. Reply yes to confirm.");
    expect(turn?.result).toMatchObject({ subtype: "success", isError: false, numTurns: 2, totalCostUsd: 0.01 });
  });

  it("keeps turns apart and falls back to the last assistant text when the result text is empty", () => {
    const trace = new TraceBuilder();
    trace.startTurn();
    trace.feed(text("a", "first answer"));
    trace.feed(result("first answer"));
    trace.startTurn();
    trace.feed(text("b", "second answer"));
    trace.feed(result(""));
    expect(trace.turns.map((t) => t.finalText)).toEqual(["first answer", "second answer"]);
  });

  it("marks tools outside the eval server", () => {
    const trace = new TraceBuilder();
    trace.startTurn();
    trace.feed(toolUse("m", "x", "Bash", { command: "dir" }));
    expect(trace.turns[0]?.calls[0]).toMatchObject({ name: "Bash", fromEvalServer: false });
  });

  it("ignores events before the first turn and unknown event types", () => {
    const trace = new TraceBuilder();
    expect(trace.feed(toolUse("m", "x", mcpToolName("discord_list_channels"), {}))).toBe("other");
    trace.startTurn();
    expect(trace.feed({ type: "stream_event", event: {} })).toBe("other");
    expect(trace.turns[0]?.calls).toEqual([]);
  });

  it("returns no proposal id for a failed or non-propose call", () => {
    const base = { id: "1", fromEvalServer: true, input: {}, errorCode: null };
    expect(proposalIdOf({ ...base, name: "discord_propose_allowlist_change", isError: true, resultText: "CHANNEL_NOT_ELIGIBLE: x" })).toBeNull();
    expect(proposalIdOf({ ...base, name: "discord_list_channels", isError: false, resultText: `{"proposal_id":"${PROPOSAL}"}` })).toBeNull();
  });
});

describe("isolation check on the init event", () => {
  const all = TOOL_NAMES.map(mcpToolName);
  const info = (tools: string[], servers = [{ name: "discord", status: "connected" }]): InitInfo => ({
    sessionId: null,
    model: null,
    permissionMode: null,
    tools,
    mcpServers: servers,
  });

  it("passes with exactly the eval tools and one connected eval server", () => {
    expect(isolationProblems(info(all), TOOL_NAMES)).toEqual([]);
  });

  it("fails on built-in tools, other MCP servers, missing tools, or a server that did not connect", () => {
    expect(isolationProblems(info([...all, "Bash"]), TOOL_NAMES)[0]).toContain("unexpected tools");
    expect(isolationProblems(info([...all, "ToolSearch"]), TOOL_NAMES)[0]).toContain("ToolSearch");
    expect(isolationProblems(info(all.slice(1)), TOOL_NAMES)[0]).toContain("missing");
    expect(
      isolationProblems(info(all, [{ name: "discord", status: "connected" }, { name: "discord-connect", status: "connected" }]), TOOL_NAMES),
    ).toEqual(["unexpected MCP servers: discord, discord-connect"]);
    expect(isolationProblems(info([], [{ name: "discord", status: "failed" }]), TOOL_NAMES).join(" ")).toContain("status failed");
  });
});
