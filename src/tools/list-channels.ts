import { z } from "zod";
import { truncationFields } from "../domain/output.js";
import { listAllowedChannels } from "../services/channels.js";
import type { ToolDefinition, ToolDeps } from "./registry.js";

const schema = z.strictObject({});

export const LIST_CHANNELS_TOOL = "discord_list_channels";

export function listChannelsTool({ ctx }: ToolDeps): ToolDefinition<typeof schema> {
  return {
    name: LIST_CHANNELS_TOOL,
    description: `List the Discord channels this server is allowed to read, with name, id, type and category. Only channels on the owner's allowlist appear. Use it to find the exact name or id of a channel, or to check which channels can be read. Do not use it to read messages or counts; the other discord_ tools accept a channel name directly. Do not use it to find channels that are not allowlisted yet; use discord_discover_channels. Returns metadata only. Example: discord_list_channels({})`,
    inputSchema: schema,
    async handle() {
      const listing = await listAllowedChannels(ctx);
      return {
        count: listing.channels.length,
        channels: listing.channels,
        not_visible: listing.notVisible,
        ...truncationFields(null),
      };
    },
  };
}
