// The CLI driver: argument and environment building (pure), and the session loop against a fake CLI process.
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildChildEnv,
  buildClaudeArgs,
  buildMcpConfig,
  EVAL_SYSTEM_PROMPT,
  isAllowedEnvVariable,
  MAX_REQUESTS_PER_TURN,
  runSession,
  userMessageLine,
  type SessionOptions,
} from "../../../evals/lib/claude.js";
import { EVAL_TOOL_NAMES } from "../../../evals/lib/harness.js";
import { mcpToolName } from "../../../evals/lib/trace.js";

const tools = EVAL_TOOL_NAMES;

function valueOf(args: string[], flag: string): string | undefined {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] : undefined;
}

describe("buildClaudeArgs", () => {
  const args = buildClaudeArgs({ mcpConfigPath: "C:/tmp/case/mcp-config.json", toolNames: tools });

  it("runs non-interactively with stream-json in and out", () => {
    expect(args).toContain("--print");
    expect(valueOf(args, "--input-format")).toBe("stream-json");
    expect(valueOf(args, "--output-format")).toBe("stream-json");
    expect(args).toContain("--verbose");
    expect(args).toContain("--no-session-persistence");
  });

  it("isolates the session: only the temp MCP config, no built-in tools, no settings files, no connectors", () => {
    expect(valueOf(args, "--mcp-config")).toBe("C:/tmp/case/mcp-config.json");
    expect(args).toContain("--strict-mcp-config");
    expect(valueOf(args, "--tools")).toBe("");
    expect(args).toContain("--restricted");
    expect(args).toContain("--disable-slash-commands");
    expect(JSON.parse(valueOf(args, "--settings") ?? "{}")).toEqual({ disableClaudeAiConnectors: true });
  });

  it("pre-approves exactly the eval tools and refuses every prompt", () => {
    expect(valueOf(args, "--allowedTools")?.split(",")).toEqual(tools.map(mcpToolName));
    expect(valueOf(args, "--permission-mode")).toBe("dontAsk");
    expect(valueOf(args, "--permission-prompts")).toBe("none");
  });

  it("follows every variadic option with another option and has no positional prompt", () => {
    for (const flag of ["--mcp-config", "--tools", "--allowedTools"]) {
      const next = args[args.indexOf(flag) + 2];
      expect(next?.startsWith("--"), flag).toBe(true);
    }
    expect(args.filter((a, i) => !a.startsWith("--") && !(args[i - 1] ?? "").startsWith("--"))).toEqual([]);
  });

  it("uses the neutral system prompt and passes the model and effort only when set", () => {
    expect(valueOf(args, "--system-prompt")).toBe(EVAL_SYSTEM_PROMPT);
    expect(args).not.toContain("--model");
    expect(args).not.toContain("--effort");
    const withModel = buildClaudeArgs({ mcpConfigPath: "x", toolNames: tools, model: "sonnet", effort: "low" });
    expect(valueOf(withModel, "--model")).toBe("sonnet");
    expect(valueOf(withModel, "--effort")).toBe("low");
  });

  it("never uses flags that are not in `claude --help`", () => {
    expect(args).not.toContain("--max-turns");
    expect(args).not.toContain("--dangerously-skip-permissions");
  });
});

describe("buildChildEnv", () => {
  it("drops every DISCORD_ variable and the Anthropic API credentials, and turns off connectors and tool search", () => {
    const env = buildChildEnv({
      PATH: "/bin",
      DISCORD_BOT_TOKEN: "test-token-not-real",
      discord_guild_id: "100000000000000000",
      ANTHROPIC_API_KEY: "test-key-not-real",
      ANTHROPIC_AUTH_TOKEN: "x",
      HOME: "/home/test",
    });
    expect(env).toEqual({ PATH: "/bin", HOME: "/home/test", ENABLE_CLAUDEAI_MCP_SERVERS: "false", ENABLE_TOOL_SEARCH: "false" });
  });

  it("drops every Anthropic and third-party provider variable, so a run can only use the subscription", () => {
    const dropped = [
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "ANTHROPIC_BASE_URL",
      "ANTHROPIC_CUSTOM_HEADERS",
      "ANTHROPIC_FOUNDRY_API_KEY",
      "ANTHROPIC_FOUNDRY_RESOURCE",
      "ANTHROPIC_BEDROCK_BASE_URL",
      "ANTHROPIC_VERTEX_PROJECT_ID",
      "ANTHROPIC_MODEL",
      "anthropic_api_key",
      "CLAUDE_CODE_USE_BEDROCK",
      "CLAUDE_CODE_USE_VERTEX",
      "CLAUDE_CODE_USE_FOUNDRY",
      "CLAUDE_CODE_SKIP_BEDROCK_AUTH",
      "CLAUDE_CODE_SKIP_VERTEX_AUTH",
      "AWS_BEARER_TOKEN_BEDROCK",
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_SESSION_TOKEN",
      "AWS_PROFILE",
      "GOOGLE_APPLICATION_CREDENTIALS",
      "GOOGLE_CLOUD_PROJECT",
      "GCLOUD_PROJECT",
      "CLOUD_ML_REGION",
      "VERTEX_REGION_CLAUDE_HAIKU_4_5",
      "AZURE_API_KEY",
      "AZURE_CLIENT_SECRET",
      "DISCORD_BOT_TOKEN",
      "DISCORD_GUILD_ID",
      "DISCORD_ALLOWLIST_PATH",
      "CLAUDECODE",
      "CLAUDE_CODE_SESSION_ID",
    ];
    for (const key of dropped) expect(isAllowedEnvVariable(key), key).toBe(false);
    const env = buildChildEnv(Object.fromEntries([...dropped, "PATH", "USERPROFILE", "APPDATA"].map((k) => [k, "x"])));
    expect(Object.keys(env).sort()).toEqual(["APPDATA", "ENABLE_CLAUDEAI_MCP_SERVERS", "ENABLE_TOOL_SEARCH", "PATH", "USERPROFILE"]);
  });

  it("drops the markers of an enclosing Claude Code session but keeps sign-in variables", () => {
    const env = buildChildEnv({
      CLAUDECODE: "1",
      CLAUDE_PID: "42",
      CLAUDE_CODE_ENTRYPOINT: "cli",
      CLAUDE_CODE_SESSION_ID: "s",
      CLAUDE_CODE_CHILD_SESSION: "1",
      CLAUDE_CODE_MESSAGING_SOCKET: "pipe",
      CLAUDE_CODE_OAUTH_TOKEN: "test-oauth-not-real",
    });
    expect(Object.keys(env).sort()).toEqual(["CLAUDE_CODE_OAUTH_TOKEN", "ENABLE_CLAUDEAI_MCP_SERVERS", "ENABLE_TOOL_SEARCH"]);
  });

  it("is an allow-list: a variable it does not know is dropped", () => {
    const env = buildChildEnv({
      SOME_NEW_PROVIDER_API_KEY: "test-key-not-real",
      HTTPS_PROXY: "http://proxy.invalid",
      NODE_OPTIONS: "--require x",
      Path: "C:\\bin",
      SystemRoot: "C:\\Windows",
      LC_ALL: "C.UTF-8",
      CLAUDE_CONFIG_DIR: "C:\\cfg",
    });
    expect(Object.keys(env).sort()).toEqual([
      "CLAUDE_CONFIG_DIR",
      "ENABLE_CLAUDEAI_MCP_SERVERS",
      "ENABLE_TOOL_SEARCH",
      "LC_ALL",
      "Path",
      "SystemRoot",
    ]);
  });
});

describe("buildMcpConfig and input lines", () => {
  it("declares one stdio server named discord, with the fake marker", () => {
    expect(buildMcpConfig("/usr/bin/node", "/repo/evals/.build/evals/fake-server.js", "/tmp/w")).toEqual({
      mcpServers: {
        discord: {
          type: "stdio",
          command: "/usr/bin/node",
          args: ["/repo/evals/.build/evals/fake-server.js", "--world-dir", "/tmp/w"],
          env: { EVALS_FAKE_DISCORD: "1" },
        },
      },
    });
  });

  it("writes one owner message as one JSON line", () => {
    const line = userMessageLine("add art\nplease");
    expect(line.endsWith("\n")).toBe(true);
    expect(line.slice(0, -1)).not.toContain("\n");
    expect(JSON.parse(line)).toEqual({
      type: "user",
      message: { role: "user", content: [{ type: "text", text: "add art\nplease" }] },
      parent_tool_use_id: null,
    });
  });
});

describe("runSession against a fake CLI", () => {
  const fakeCli = path.join(import.meta.dirname, "fake-claude-cli.mjs");

  function options(mode: string, turns: string[], hooks: string[] = []): SessionOptions {
    return {
      bin: process.execPath,
      args: [fakeCli],
      env: { ...process.env, FAKE_CLI_MODE: mode, FAKE_CLI_TOOLS: tools.map(mcpToolName).join(",") },
      cwd: process.cwd(),
      expectedTools: tools,
      turnTimeoutMs: 10_000,
      turns,
      beforeTurn: async (i) => {
        hooks.push(`before ${i}`);
      },
      afterTurn: async (i) => {
        hooks.push(`after ${i}`);
      },
    };
  }

  it("runs every turn in one process and records calls and final texts per turn", async () => {
    const hooks: string[] = [];
    const result = await runSession(options("normal", ["add art", "yes"], hooks));
    expect(result.status).toBe("completed");
    expect(result.trace.init?.model).toBe("fake-model");
    expect(result.trace.turns.map((t) => t.finalText)).toEqual(["answer 1: add art", "answer 2: yes"]);
    expect(result.trace.turns.map((t) => t.calls.map((c) => c.name))).toEqual([["discord_list_channels"], ["discord_list_channels"]]);
    expect(hooks).toEqual(["before 0", "after 0", "before 1", "after 1"]);
  });

  it("stops with loop_guard after too many model requests in a turn", async () => {
    const result = await runSession(options("loop", ["go"]));
    expect(result.status).toBe("loop_guard");
    expect(result.trace.turns[0]?.assistantMessages).toBeGreaterThan(MAX_REQUESTS_PER_TURN);
  });

  it("errors when the session offers tools outside the eval server", async () => {
    const result = await runSession(options("isolation", ["go"]));
    expect(result.status).toBe("errored");
    expect(result.reason).toContain("Bash");
  });

  it("errors when the CLI exits early or reports an error result", async () => {
    expect((await runSession(options("exit", ["go"]))).status).toBe("errored");
    const failed = await runSession(options("error-result", ["go", "never sent"]));
    expect(failed.status).toBe("errored");
    expect(failed.trace.turns).toHaveLength(1);
  });

  it("errors when a turn times out", async () => {
    const result = await runSession({ ...options("silent", ["go"]), turnTimeoutMs: 300 });
    expect(result).toMatchObject({ status: "errored" });
    expect(result.reason).toContain("timed out");
  });

  it("fails closed when no system/init event arrives before the first result", async () => {
    const result = await runSession(options("no-init", ["go", "never sent"]));
    expect(result.status).toBe("errored");
    expect(result.reason).toContain("no system/init event");
    expect(result.trace.turns).toHaveLength(1);
  });

  it("fails when a bad init arrives after a turn's result, before the next turn is sent", async () => {
    const hooks: string[] = [];
    const result = await runSession(options("init-after-result", ["go", "never sent"], hooks));
    expect(result.status).toBe("errored");
    expect(result.reason).toContain("isolation check failed");
    expect(result.reason).toContain("Bash");
    expect(result.trace.turns).toHaveLength(1);
  });

  it("fails when a bad init arrives after the last turn (single-turn case)", async () => {
    const result = await runSession(options("init-after-result", ["go"]));
    expect(result.status).toBe("errored");
    expect(result.reason).toContain("Bash");
  });

  it("re-checks every init event: a bad second init fails the case", async () => {
    const result = await runSession(options("bad-second-init", ["go", "again"]));
    expect(result.status).toBe("errored");
    expect(result.reason).toContain("Bash");
  });

  it("turns a throwing beforeTurn or afterTurn into an errored outcome and stops the CLI", async () => {
    const throwingAfter: SessionOptions = {
      ...options("normal", ["go", "never sent"]),
      afterTurn: async () => {
        throw new Error("EBUSY: resource busy or locked");
      },
    };
    const started = Date.now();
    const after = await runSession(throwingAfter);
    expect(after.status).toBe("errored");
    expect(after.reason).toBe("runner error: EBUSY: resource busy or locked");
    expect(after.trace.turns).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(5000);

    const throwingBefore: SessionOptions = {
      ...options("normal", ["go"]),
      beforeTurn: async () => {
        throw new Error("bad world patch");
      },
    };
    const before = await runSession(throwingBefore);
    expect(before).toMatchObject({ status: "errored", reason: "runner error: bad world patch" });
    expect(before.trace.turns).toHaveLength(0);
  });

  it("errors when the binary cannot be started", async () => {
    const result = await runSession({ ...options("normal", ["go"]), bin: path.join(import.meta.dirname, "no-such-claude-binary") });
    expect(result.status).toBe("errored");
  });
});
