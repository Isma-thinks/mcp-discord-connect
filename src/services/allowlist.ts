// Allowlist management: discovery (read-only), two-step propose and confirm, and the startup seed.
// Writes go only through the AllowlistStore port. Proposals are held in memory (ARCHITECTURE section 5).
import { randomBytes } from "node:crypto";
import {
  ALLOWLIST_CAP,
  DISCOVERABLE_TYPES,
  ID_FORMAT_MESSAGE,
  applyChange,
  ineligibilityReason,
  isChannelId,
  resolveRemoval,
  verifyAddition,
  visibilityOf,
  type Check,
  type CheckId,
} from "../domain/allowlist.js";
import { ABSENT_REVISION, type AllowlistStore } from "../domain/ports.js";
import type { Allowlist, AllowlistEntry, GuildSnapshot } from "../domain/types.js";
import { toIso } from "../domain/window.js";
import { AppError } from "../errors.js";
import type { Logger } from "../logging/logger.js";
import { echo, type ServiceContext } from "./context.js";

export const PROPOSAL_TTL_MS = 10 * 60_000;
export const PROPOSAL_EXPIRY_MINUTES = PROPOSAL_TTL_MS / 60_000;
export const MAX_PENDING_PROPOSALS = 20;
/** proposal_id: "prop_" plus 22 URL-safe characters (16 random bytes, base64url). */
export const PROPOSAL_ID_PATTERN = /^prop_[A-Za-z0-9_-]{22}$/;

export interface DiscoveredChannel {
  name: string;
  id: string;
  type: string;
  category: string | null;
  allowed: boolean;
  eligible: boolean;
  /** Why the channel cannot be added; null when eligible. */
  reason: string | null;
  visibility: "public" | "restricted";
}

export interface DiscoveryResult {
  channels: DiscoveredChannel[];
  allowlistedUnseen: number;
}

export interface ProposalReport {
  proposalId: string;
  action: "add" | "remove";
  channel: { name: string; id: string; type: string; category: string | null };
  /** Null for remove. */
  visibility: "public" | "restricted" | null;
  requiresAcknowledgement: boolean;
  /** Null for remove. */
  checks: { check: CheckId; passed: boolean }[] | null;
  allowlistCountAfter: number;
}

export interface ConfirmResult {
  action: "add" | "remove";
  channel: { name: string; id: string };
  /** Null for remove. */
  visibility: "public" | "restricted" | null;
  acknowledgedRestricted: boolean;
  allowlistCount: number;
}

interface PendingProposal {
  action: "add" | "remove";
  channelId: string;
  channelName: string;
  baseRevision: string;
  expiresAtMs: number;
}

function invalidProposal(): AppError {
  return new AppError(
    "PROPOSAL_INVALID",
    "This proposal is unknown, expired, already used, or the allowlist changed after it was made. Nothing was changed.",
  );
}

function verificationError(check: Check | null): AppError {
  return new AppError(check?.code ?? "INVALID_INPUT", check?.message ?? "This channel cannot be added.");
}

function newProposalId(): string {
  return `prop_${randomBytes(16).toString("base64url")}`;
}

export function createAllowlistService(ctx: ServiceContext) {
  const pending = new Map<string, PendingProposal>();

  const snapshotOf = async (): Promise<GuildSnapshot> => ({
    guildId: ctx.guildId,
    channels: await ctx.port.listChannels(ctx.guildId),
  });

  const purgeExpired = (nowMs: number): void => {
    for (const [id, proposal] of pending) {
      if (nowMs >= proposal.expiresAtMs) pending.delete(id);
    }
  };

  const remember = (id: string, proposal: PendingProposal): void => {
    while (pending.size >= MAX_PENDING_PROPOSALS) {
      const [oldest] = pending.keys();
      if (oldest === undefined) break;
      pending.delete(oldest);
    }
    pending.set(id, proposal);
  };

  return {
    async discover({ allowedOnly }: { allowedOnly: boolean }): Promise<DiscoveryResult> {
      const { allowlist } = await ctx.store.load();
      const snapshot = await ctx.port.listChannels(ctx.guildId);
      const allowed = new Set(allowlist.channels.map((e) => e.id));
      const visible = snapshot.filter((c) => c.botCanView);
      const visibleIds = new Set(visible.map((c) => c.id));

      const channels: DiscoveredChannel[] = visible
        .filter((c) => DISCOVERABLE_TYPES.includes(c.type) && !c.nsfw)
        .filter((c) => !allowedOnly || allowed.has(c.id))
        .map((c) => {
          const reason = ineligibilityReason(c);
          return {
            name: c.name,
            id: c.id,
            type: c.type,
            category: c.parentName,
            allowed: allowed.has(c.id),
            eligible: reason === null,
            reason,
            visibility: visibilityOf(c),
          };
        });

      return {
        channels,
        allowlistedUnseen: allowlist.channels.filter((e) => !visibleIds.has(e.id)).length,
      };
    },

    async propose({ action, channel }: { action: "add" | "remove"; channel: string }): Promise<ProposalReport> {
      const nowMs = ctx.now();
      purgeExpired(nowMs);
      const { allowlist, revision } = await ctx.store.load();

      // Each branch yields the report and the channel the proposal is bound to. One remember and one return follow.
      let target: { channelId: string; channelName: string; report: Omit<ProposalReport, "proposalId"> };
      if (action === "add") {
        if (!isChannelId(channel)) {
          throw new AppError("INVALID_INPUT", ID_FORMAT_MESSAGE);
        }
        const verification = verifyAddition(await snapshotOf(), allowlist, channel, ALLOWLIST_CAP, nowMs);
        const found = verification.channel;
        if (verification.failure !== null || verification.entry === null || found === null) {
          throw verificationError(verification.failure);
        }
        target = {
          channelId: found.id,
          channelName: found.name,
          report: {
            action,
            channel: { name: found.name, id: found.id, type: found.type, category: found.parentName },
            visibility: verification.visibility,
            requiresAcknowledgement: verification.visibility === "restricted",
            checks: verification.checks.map((c) => ({ check: c.check, passed: c.passed })),
            allowlistCountAfter: verification.allowlistCountAfter,
          },
        };
      } else {
        const resolution = resolveRemoval(allowlist, channel.trim());
        if (resolution.kind === "absent") {
          throw new AppError(
            "CHANNEL_NOT_ALLOWED",
            `${echo(channel.trim())} is not on the allowlist, so there is nothing to remove. Call discord_list_channels to see the current entries.`,
          );
        }
        if (resolution.kind === "ambiguous") {
          throw new AppError(
            "CHANNEL_AMBIGUOUS",
            `${echo(channel.trim())} matches ${resolution.matches.length} allowlisted channels. Retry with one id.`,
          );
        }
        const entry = resolution.entry;
        target = {
          channelId: entry.id,
          channelName: entry.name,
          report: {
            action,
            channel: { name: entry.name, id: entry.id, type: entry.type, category: null },
            visibility: null,
            requiresAcknowledgement: false,
            checks: null,
            allowlistCountAfter: allowlist.channels.length - 1,
          },
        };
      }

      const proposalId = newProposalId();
      remember(proposalId, {
        action,
        channelId: target.channelId,
        channelName: target.channelName,
        baseRevision: revision,
        expiresAtMs: nowMs + PROPOSAL_TTL_MS,
      });
      return { proposalId, ...target.report };
    },

    async confirm({
      proposalId,
      acknowledgeRestricted,
    }: {
      proposalId: string;
      acknowledgeRestricted: boolean;
    }): Promise<ConfirmResult> {
      const nowMs = ctx.now();
      const proposal = pending.get(proposalId);
      if (!proposal || nowMs >= proposal.expiresAtMs) {
        pending.delete(proposalId);
        throw invalidProposal();
      }
      // Claim the proposal before the first await. A concurrent confirm with the same id now finds nothing.
      pending.delete(proposalId);

      let visibility: "public" | "restricted" | null = null;
      let allowlistCount: number;
      try {
        const { allowlist, revision } = await ctx.store.load();
        if (revision !== proposal.baseRevision) {
          throw invalidProposal();
        }

        let next: Allowlist;
        if (proposal.action === "add") {
          const verification = verifyAddition(await snapshotOf(), allowlist, proposal.channelId, ALLOWLIST_CAP, nowMs);
          if (verification.failure !== null || verification.entry === null) {
            throw verificationError(verification.failure);
          }
          visibility = verification.visibility;
          if (visibility === "restricted" && !acknowledgeRestricted) {
            throw new AppError(
              "CONFIRMATION_REQUIRED",
              "This channel is restricted (not visible to everyone). Show the owner the proposal report and get a separate explicit yes, then retry with acknowledge_restricted set to true.",
            );
          }
          next = applyChange(allowlist, { kind: "add", entry: verification.entry });
        } else {
          next = applyChange(allowlist, { kind: "remove", id: proposal.channelId });
        }

        await ctx.store.commit(next, revision);
        allowlistCount = next.channels.length;
      } catch (err) {
        // Restore only the outcomes that spec 3.7 keeps valid: the owner may still say yes, or the write may be retried.
        // Every other outcome consumes the proposal.
        if (err instanceof AppError && (err.code === "CONFIRMATION_REQUIRED" || err.code === "ALLOWLIST_WRITE_FAILED")) {
          pending.set(proposalId, proposal);
        }
        throw err;
      }

      return {
        action: proposal.action,
        channel: { name: proposal.channelName, id: proposal.channelId },
        visibility,
        acknowledgedRestricted: visibility === "restricted" && acknowledgeRestricted,
        allowlistCount,
      };
    },
  };
}

/** The allowlist use cases, as the tools consume them. */
export type AllowlistService = ReturnType<typeof createAllowlistService>;

/**
 * Startup seed (ARCHITECTURE section 5). An existing file always wins; the env ids seed only a missing file.
 * Throws CONFIG_INVALID through the store if the file is corrupt or belongs to another guild.
 */
export async function initializeAllowlist(
  store: AllowlistStore,
  guildId: string,
  seedIds: readonly string[],
  nowMs: number,
  logger: Logger,
): Promise<void> {
  const { allowlist, revision } = await store.load();
  if (revision !== ABSENT_REVISION) {
    const existing = new Set(allowlist.channels.map((e) => e.id));
    const same = existing.size === seedIds.length && seedIds.every((id) => existing.has(id));
    if (seedIds.length > 0 && !same) {
      logger.warn("DISCORD_ALLOWED_CHANNEL_IDS is ignored because the allowlist file already exists.");
    }
    return;
  }
  if (seedIds.length === 0) return;

  const channels: AllowlistEntry[] = seedIds.map((id) => ({
    id,
    name: id,
    type: "unknown",
    visibility: "unknown",
    source: "env_seed",
    addedAt: toIso(nowMs),
  }));
  await store.commit({ guildId, channels }, ABSENT_REVISION);
  logger.info("Allowlist file created from DISCORD_ALLOWED_CHANNEL_IDS.", { count: channels.length });
}
