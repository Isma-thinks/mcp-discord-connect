// The tool inventory: which tools the server registers, in listing order (V0.2_DESIGN groundwork G2, G3).
import type { z } from "zod";
import { ACTIVITY_STATS_TOOL, activityStatsTool } from "./activity-stats.js";
import { CONFIRM_ALLOWLIST_CHANGE_TOOL, confirmAllowlistChangeTool } from "./confirm-allowlist-change.js";
import { DISCOVER_CHANNELS_TOOL, discoverChannelsTool } from "./discover-channels.js";
import { LIST_CHANNELS_TOOL, listChannelsTool } from "./list-channels.js";
import { PROPOSE_ALLOWLIST_CHANGE_TOOL, proposeAllowlistChangeTool } from "./propose-allowlist-change.js";
import { RECENT_MESSAGES_TOOL, recentMessagesTool } from "./recent-messages.js";
import type { ToolDefinition, ToolDeps } from "./registry.js";
import { UNANSWERED_TOOL, unansweredTool } from "./unanswered.js";

/**
 * The single list of shipped tools, in listing order. Adding a tool means adding it here; TOOL_NAMES, the server
 * registration and the tests follow. v0.1 has one configuration (reads and allowlist management).
 */
const TOOLS = [
  { name: LIST_CHANNELS_TOOL, factory: listChannelsTool },
  { name: RECENT_MESSAGES_TOOL, factory: recentMessagesTool },
  { name: ACTIVITY_STATS_TOOL, factory: activityStatsTool },
  { name: UNANSWERED_TOOL, factory: unansweredTool },
  { name: DISCOVER_CHANNELS_TOOL, factory: discoverChannelsTool },
  { name: PROPOSE_ALLOWLIST_CHANGE_TOOL, factory: proposeAllowlistChangeTool },
  { name: CONFIRM_ALLOWLIST_CHANGE_TOOL, factory: confirmAllowlistChangeTool },
] as const;

export type ToolName = (typeof TOOLS)[number]["name"];

/** Tool names in listing order. */
export const TOOL_NAMES = TOOLS.map((t) => t.name) as unknown as readonly [ToolName, ...ToolName[]];

/** The tool definitions createServer registers. */
export function buildToolDefinitions(deps: ToolDeps): ToolDefinition<z.ZodType>[] {
  return TOOLS.map((t): ToolDefinition<z.ZodType> => t.factory(deps));
}
