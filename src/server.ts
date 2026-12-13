// Composition root for the MCP surface: builds services, tools and the prompt, and wires them into an SDK Server.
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
import { draftAnnouncementPrompt } from "./prompts/draft-announcement.js";
import { AppError, toClientFailure } from "./errors.js";
import type { Logger } from "./logging/logger.js";
import { createAllowlistService } from "./services/allowlist.js";
import type { ServiceContext } from "./services/context.js";
import { activityStatsTool } from "./tools/activity-stats.js";
import { confirmAllowlistChangeTool } from "./tools/confirm-allowlist-change.js";
import { discoverChannelsTool } from "./tools/discover-channels.js";
import { listChannelsTool } from "./tools/list-channels.js";
import { proposeAllowlistChangeTool } from "./tools/propose-allowlist-change.js";
import { recentMessagesTool } from "./tools/recent-messages.js";
import { createToolRegistry, type ToolDeps } from "./tools/registry.js";
import { unansweredTool } from "./tools/unanswered.js";

export interface ServerDeps extends ServiceContext {
  logger: Logger;
  /** Secrets to mask in every error text. */
  secrets: readonly string[];
  newRequestId: () => string;
  version: string;
}

export function createServer(deps: ServerDeps): Server {
  const toolDeps: ToolDeps = { ctx: deps, allowlist: createAllowlistService(deps) };
  const registry = createToolRegistry(
    [
      listChannelsTool(toolDeps),
      recentMessagesTool(toolDeps),
      activityStatsTool(toolDeps),
      unansweredTool(toolDeps),
      discoverChannelsTool(toolDeps),
      proposeAllowlistChangeTool(toolDeps),
      confirmAllowlistChangeTool(toolDeps),
    ],
    { logger: deps.logger, now: deps.now, newRequestId: deps.newRequestId, secrets: deps.secrets },
  );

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

  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: [
      {
        name: draftAnnouncementPrompt.name,
        description: draftAnnouncementPrompt.description,
        arguments: draftAnnouncementPrompt.arguments,
      },
    ],
  }));

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    if (request.params.name !== draftAnnouncementPrompt.name) {
      throw new McpError(McpErrorCode.InvalidParams, "Unknown prompt.");
    }
    let text: string;
    try {
      text = draftAnnouncementPrompt.render(request.params.arguments ?? {});
    } catch (err) {
      const clientText =
        err instanceof AppError
          ? toClientFailure(err, deps.secrets, deps.newRequestId()).text
          : "INTERNAL: invalid prompt arguments.";
      throw new McpError(McpErrorCode.InvalidParams, clientText);
    }
    return {
      description: draftAnnouncementPrompt.description,
      messages: [{ role: "user" as const, content: { type: "text" as const, text } }],
    };
  });

  return server;
}
