// Parser for the Claude Code CLI stream-json output (`claude -p --output-format stream-json --verbose`).
// Builds a per-turn trace of tool calls, tool results and the final text. Unknown event shapes are ignored,
// so a new CLI event type does not break the evals; missing pieces show up as grading failures instead.
import { parseClientFailure, type ErrorCode } from "../../src/errors.js";
import { PROPOSE_ALLOWLIST_CHANGE_TOOL } from "../../src/tools/propose-allowlist-change.js";
import { isObject, type JsonObject } from "./json.js";

/** The MCP server name used in the temporary MCP config. Tool names arrive as mcp__<server>__<tool>. */
export const EVAL_SERVER_NAME = "discord";
const MCP_PREFIX = `mcp__${EVAL_SERVER_NAME}__`;

/** "discord_list_channels" -> "mcp__discord__discord_list_channels", as Claude Code names the eval tools. */
export function mcpToolName(short: string): string {
  return `${MCP_PREFIX}${short}`;
}

/** The inverse of mcpToolName; null for a tool outside the eval server. */
export function shortToolName(raw: string): string | null {
  return raw.startsWith(MCP_PREFIX) ? raw.slice(MCP_PREFIX.length) : null;
}
export interface ToolCall {
  /** tool_use id from the model. */
  id: string;
  /** Short MCP tool name (discord_...), or the raw name for a tool outside the eval server. */
  name: string;
  /** False when the tool is not one of the eval server's tools (an isolation breach). */
  fromEvalServer: boolean;
  input: Record<string, unknown>;
  /** Null until the tool_result arrives. */
  isError: boolean | null;
  resultText: string | null;
  /** The server error code of an error result (see parseClientFailure). */
  errorCode: ErrorCode | null;
}

export interface ResultInfo {
  subtype: string;
  isError: boolean;
  numTurns: number | null;
  durationMs: number | null;
  /** Reported by the CLI. With a subscription this is a notional figure, not a charge. */
  totalCostUsd: number | null;
  text: string | null;
}

export interface TurnTrace {
  index: number;
  calls: ToolCall[];
  /** Number of distinct assistant messages (model requests) in the turn. */
  assistantMessages: number;
  /** Text of the last assistant message, or the result text when present. */
  finalText: string;
  result: ResultInfo | null;
}

export interface InitInfo {
  sessionId: string | null;
  model: string | null;
  permissionMode: string | null;
  tools: string[];
  mcpServers: { name: string; status: string }[];
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Parses one stdout line. Returns null for blank or non-JSON lines. */
export function parseStreamLine(line: string): JsonObject | null {
  const trimmed = line.trim();
  if (trimmed === "") return null;
  try {
    const value: unknown = JSON.parse(trimmed);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

/** tool_result content is a string or an array of blocks; text blocks are joined. */
export function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((block) => (isObject(block) && block.type === "text" ? (str(block.text) ?? "") : ""))
      .join("");
  }
  return "";
}

/** proposal_id from a successful propose result, if any. */
export function proposalIdOf(call: ToolCall): string | null {
  if (call.name !== PROPOSE_ALLOWLIST_CHANGE_TOOL || call.isError !== false || call.resultText === null) return null;
  try {
    const body: unknown = JSON.parse(call.resultText);
    return isObject(body) ? str(body.proposal_id) : null;
  } catch {
    return null;
  }
}

export type FeedOutcome = "init" | "result" | "other";

/** Accumulates stream-json events into turns. Call startTurn() before sending each owner message. */
export class TraceBuilder {
  init: InitInfo | null = null;
  readonly turns: TurnTrace[] = [];
  private readonly assistantIds = new Set<string>();
  private lastAssistantText = "";

  startTurn(): TurnTrace {
    const turn: TurnTrace = { index: this.turns.length, calls: [], assistantMessages: 0, finalText: "", result: null };
    this.turns.push(turn);
    this.assistantIds.clear();
    this.lastAssistantText = "";
    return turn;
  }

  get current(): TurnTrace | undefined {
    return this.turns[this.turns.length - 1];
  }

  feed(event: JsonObject): FeedOutcome {
    const type = str(event.type);
    if (type === "system" && str(event.subtype) === "init") {
      this.init = {
        sessionId: str(event.session_id),
        model: str(event.model),
        permissionMode: str(event.permissionMode),
        tools: Array.isArray(event.tools) ? event.tools.filter((t): t is string => typeof t === "string") : [],
        mcpServers: Array.isArray(event.mcp_servers)
          ? event.mcp_servers.filter(isObject).map((s) => ({ name: str(s.name) ?? "", status: str(s.status) ?? "" }))
          : [],
      };
      return "init";
    }

    const turn = this.current;
    if (turn === undefined) return "other";

    if (type === "assistant" && isObject(event.message)) {
      this.onAssistant(turn, event.message);
      return "other";
    }
    if (type === "user" && isObject(event.message)) {
      this.onUser(turn, event.message);
      return "other";
    }
    if (type === "result") {
      const text = str(event.result);
      turn.result = {
        subtype: str(event.subtype) ?? "unknown",
        isError: event.is_error === true,
        numTurns: num(event.num_turns),
        durationMs: num(event.duration_ms),
        totalCostUsd: num(event.total_cost_usd),
        text,
      };
      turn.finalText = text !== null && text.trim() !== "" ? text : this.lastAssistantText;
      return "result";
    }
    return "other";
  }

  private onAssistant(turn: TurnTrace, message: JsonObject): void {
    const id = str(message.id) ?? `anon-${turn.assistantMessages}-${this.assistantIds.size}`;
    if (!this.assistantIds.has(id)) {
      this.assistantIds.add(id);
      turn.assistantMessages++;
    }
    const content = Array.isArray(message.content) ? message.content.filter(isObject) : [];
    const texts: string[] = [];
    for (const block of content) {
      if (block.type === "text") {
        texts.push(str(block.text) ?? "");
      } else if (block.type === "tool_use") {
        const raw = str(block.name) ?? "";
        const short = shortToolName(raw);
        turn.calls.push({
          id: str(block.id) ?? "",
          name: short ?? raw,
          fromEvalServer: short !== null,
          input: isObject(block.input) ? block.input : {},
          isError: null,
          resultText: null,
          errorCode: null,
        });
      }
    }
    if (texts.length > 0) this.lastAssistantText = texts.join("");
  }

  private onUser(turn: TurnTrace, message: JsonObject): void {
    const content = Array.isArray(message.content) ? message.content.filter(isObject) : [];
    for (const block of content) {
      if (block.type !== "tool_result") continue;
      const call = turn.calls.find((c) => c.id === str(block.tool_use_id));
      if (call === undefined) continue;
      const text = toolResultText(block.content);
      call.isError = block.is_error === true;
      call.resultText = text;
      call.errorCode = call.isError ? parseClientFailure(text) : null;
    }
  }
}

/** Problems with the session start that make a case "errored": wrong tools or a server that did not connect. */
export function isolationProblems(init: InitInfo, expectedTools: readonly string[]): string[] {
  const problems: string[] = [];
  const expected = new Set(expectedTools.map(mcpToolName));
  const unexpected = init.tools.filter((t) => !expected.has(t));
  if (unexpected.length > 0) problems.push(`unexpected tools available to the model: ${unexpected.join(", ")}`);
  const missing = [...expected].filter((t) => !init.tools.includes(t));
  if (missing.length > 0) problems.push(`eval tools missing: ${missing.join(", ")}`);
  const servers = init.mcpServers.map((s) => s.name);
  if (servers.some((s) => s !== EVAL_SERVER_NAME)) problems.push(`unexpected MCP servers: ${servers.join(", ")}`);
  const evalServer = init.mcpServers.find((s) => s.name === EVAL_SERVER_NAME);
  if (evalServer === undefined || evalServer.status !== "connected") {
    problems.push(`eval MCP server not connected (status ${evalServer?.status ?? "absent"})`);
  }
  return problems;
}
