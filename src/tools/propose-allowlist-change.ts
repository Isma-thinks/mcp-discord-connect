import { z } from "zod";
import { ALLOWLIST_CAP } from "../domain/allowlist.js";
import { PROPOSAL_EXPIRY_MINUTES } from "../services/allowlist.js";
import { channelRefSchema } from "./schema.js";
import type { ToolDefinition, ToolDeps } from "./registry.js";

const schema = z.strictObject({
  action: z
    .enum(["add", "remove"], { error: 'action must be "add" or "remove".' })
    .describe("add to put a channel on the allowlist, or remove to take one off."),
  channel: channelRefSchema({
    describe:
      "For add: the channel id from discord_discover_channels, such as 100000000000000005. For remove: the id or the allowlist name, such as patreon-help.",
  }),
});

const NEXT = "Show this report to the owner. Do not call discord_confirm_allowlist_change until the owner replies yes.";

export const PROPOSE_ALLOWLIST_CHANGE_TOOL = "discord_propose_allowlist_change";

export function proposeAllowlistChangeTool({ allowlist }: ToolDeps): ToolDefinition<typeof schema> {
  return {
    name: PROPOSE_ALLOWLIST_CHANGE_TOOL,
    description: `Check whether one channel can be added to, or removed from, the owner's local read allowlist, and return a verification report with a proposal_id. It changes nothing: the allowlist is not modified until discord_confirm_allowlist_change is called with that proposal_id. Use it when the owner asks to add a channel (pass its id from discord_discover_channels) or to remove one (pass its id or its allowlist name). Do not use it to read messages, and do not treat a passing report as a finished change. Show the report to the owner and wait for their explicit yes before confirming. Proposals are single use and expire after ${PROPOSAL_EXPIRY_MINUTES} minutes. Nothing is written to Discord. Example: discord_propose_allowlist_change({"action": "add", "channel": "100000000000000005"})`,
    inputSchema: schema,
    async handle(input) {
      const report = await allowlist.propose({ action: input.action, channel: input.channel });
      const common = {
        proposal_id: report.proposalId,
        action: report.action,
        channel: {
          name: report.channel.name,
          id: report.channel.id,
          type: report.channel.type,
          category: report.channel.category,
        },
        requires_acknowledgement: report.requiresAcknowledgement,
        allowlist_count_after: report.allowlistCountAfter,
        max_entries: ALLOWLIST_CAP,
        expires_in_minutes: PROPOSAL_EXPIRY_MINUTES,
        next: NEXT,
      };
      return {
        ...common,
        ...(report.action === "add" ? { visibility: report.visibility, checks: report.checks } : {}),
      };
    },
  };
}
