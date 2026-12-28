// Composition root for the MCP surface: builds services, tools and prompts, and wires them into an SDK Server.
// Uses the low-level Server so input validation failures are tool results (isError), not SDK protocol errors.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ErrorCode as McpErrorCode,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { createPromptRegistry } from "./prompts/registry.js";
import { AppError, toClientFailure } from "./errors.js";
import type { Logger } from "./logging/logger.js";
import { createAllowlistService } from "./services/allowlist.js";
import type { ServiceContext } from "./services/context.js";
import { buildToolDefinitions } from "./tools/inventory.js";
import { createToolRegistry, type ToolDeps } from "./tools/registry.js";

export interface ServerDeps extends ServiceContext {
  logger: Logger;
  /** Secrets to mask in every error text. */
  secrets: readonly string[];
  newRequestId: () => string;
  version: string;
}

export function createServer(deps: ServerDeps): Server {
  const toolDeps: ToolDeps = { ctx: deps, allowlist: createAllowlistService(deps) };
  const registry = createToolRegistry(buildToolDefinitions(toolDeps), {
    logger: deps.logger,
    now: deps.now,
    newRequestId: deps.newRequestId,
    secrets: deps.secrets,
  });
  const prompts = createPromptRegistry();

  const server = new Server(
    { name: "discord", version: deps.version },
    { capabilities: { tools: {}, prompts: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: registry.list() }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const result = await registry.call(request.params.name, request.params.arguments);
    if (result === undefined) {
      throw new McpError(McpErrorCode.InvalidParams, "Unknown tool.");
    }
    return result;
  });

  server.setRequestHandler(ListPromptsRequestSchema, async () => ({ prompts: prompts.list() }));

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const prompt = prompts.get(request.params.name);
    if (prompt === undefined) {
      throw new McpError(McpErrorCode.InvalidParams, "Unknown prompt.");
    }
    let text: string;
    try {
      text = prompt.render(request.params.arguments ?? {});
    } catch (err) {
      const clientText =
        err instanceof AppError
          ? toClientFailure(err, deps.secrets, deps.newRequestId()).text
          : "INTERNAL: invalid prompt arguments.";
      throw new McpError(McpErrorCode.InvalidParams, clientText);
    }
    return {
      description: prompt.description,
      messages: [{ role: "user" as const, content: { type: "text" as const, text } }],
    };
  });

  return server;
}
