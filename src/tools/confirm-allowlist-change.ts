import { z } from "zod";
import { ALLOWLIST_CAP } from "../domain/allowlist.js";
import { PROPOSAL_EXPIRY_MINUTES, PROPOSAL_ID_PATTERN } from "../services/allowlist.js";
import type { ToolDefinition, ToolDeps } from "./registry.js";

const schema = z.strictObject({
  proposal_id: z
    .string({ error: "proposal_id must be the proposal_id from a discord_propose_allowlist_change report" })
    .regex(PROPOSAL_ID_PATTERN, {
      error: "proposal_id must be the proposal_id from a discord_propose_allowlist_change report",
    })
    .describe("The proposal_id from the verification report of discord_propose_allowlist_change. Single use."),
  acknowledge_restricted: z
    .boolean({ error: "acknowledge_restricted must be true or false" })
    .default(false)
    .describe("Set to true only when the report says requires_acknowledgement and the owner agreed to add a restricted channel."),
});

const NEXT = "Tell the owner the change is saved. Use discord_list_channels if the current list is needed.";

export const CONFIRM_ALLOWLIST_CHANGE_TOOL = "discord_confirm_allowlist_change";

export function confirmAllowlistChangeTool({ allowlist }: ToolDeps): ToolDefinition<typeof schema> {
  return {
    name: CONFIRM_ALLOWLIST_CHANGE_TOOL,
    description: `Commit a proposal from discord_propose_allowlist_change to the local allowlist file. Nothing in Discord changes. Call it only after the owner has seen that proposal's verification report and replied yes in this conversation. Do not call it to check a channel (use discord_propose_allowlist_change), do not call it for a proposal the owner has not approved, and never invent a proposal_id. If the report says requires_acknowledgement, set acknowledge_restricted to true only after the owner has agreed to that specifically. Proposals are single use and expire after ${PROPOSAL_EXPIRY_MINUTES} minutes. Example: discord_confirm_allowlist_change({"proposal_id": "prop_EXAMPLE000000000000000", "acknowledge_restricted": false})`,
    inputSchema: schema,
    async handle(input) {
      const result = await allowlist.confirm({
        proposalId: input.proposal_id,
        acknowledgeRestricted: input.acknowledge_restricted,
      });
      const base = {
        action: result.action,
        channel: result.channel,
        allowlist_count: result.allowlistCount,
        max_entries: ALLOWLIST_CAP,
        next: NEXT,
      };
      return {
        ...base,
        ...(result.action === "add"
          ? { visibility: result.visibility, acknowledged_restricted: result.acknowledgedRestricted }
          : {}),
      };
    },
  };
}
