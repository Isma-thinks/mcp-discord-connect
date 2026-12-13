// Allowlist verification and changes. Pure: takes a snapshot, the current allowlist, the cap and `now`.
// Every check is evaluated and reported; the failure code comes from the first failing check (ARCHITECTURE section 5).
import type { Allowlist, AllowlistEntry, ChannelSnapshot, ChannelType, GuildSnapshot, Visibility } from "./types.js";
import { toIso } from "./window.js";

/** Error codes this layer can produce. A subset of the codes in src/errors.ts. */
export type VerificationCode =
  | "INVALID_INPUT"
  | "CHANNEL_NOT_FOUND"
  | "CHANNEL_NOT_ELIGIBLE"
  | "CHANNEL_DUPLICATE"
  | "CHANNEL_NAME_COLLISION"
  | "ALLOWLIST_FULL";

export type CheckId =
  | "id_format"
  | "exists_in_guild"
  | "eligible_type"
  | "not_nsfw"
  | "bot_permissions"
  | "not_duplicate"
  | "name_unique"
  | "under_cap";

export interface Check {
  check: CheckId;
  passed: boolean;
  code: VerificationCode | null;
  /** Client-safe failure text. Null when the check passed or cannot be evaluated because the channel is missing. */
  message: string | null;
}

export interface AddVerification {
  checks: Check[];
  failure: Check | null;
  channel: ChannelSnapshot | null;
  visibility: Exclude<Visibility, "unknown">;
  /** The entry to commit, present only when every check passed. */
  entry: AllowlistEntry | null;
  allowlistCountAfter: number;
}

export type AllowlistChange = { kind: "add"; entry: AllowlistEntry } | { kind: "remove"; id: string };

export type RemovalResolution =
  | { kind: "found"; entry: AllowlistEntry }
  | { kind: "absent" }
  | { kind: "ambiguous"; matches: AllowlistEntry[] };

/** Maximum allowlist entries (ARCHITECTURE A7). */
export const ALLOWLIST_CAP = 50;

/** Types that can be added to the allowlist in v0.1. Forum channels are excluded: the adapter cannot read forum posts (OQ-5). */
export const ELIGIBLE_TYPES: readonly ChannelType[] = ["text", "announcement"];
/** Types that discovery lists. Forum channels appear with eligible false and a reason. */
export const DISCOVERABLE_TYPES: readonly ChannelType[] = ["text", "announcement", "forum"];

/** Channel and guild ids: 17 to 20 digits. */
export const CHANNEL_ID_PATTERN = /^\d{17,20}$/;

/** Client-facing text when an add reference is not a channel id. */
export const ID_FORMAT_MESSAGE =
  "To add a channel, pass its id (17 to 20 digits) from discord_discover_channels, not its name.";

/** Client-facing hint after a CHANNEL_NOT_ALLOWED refusal by a read tool. */
export const CHANNEL_NOT_ALLOWED_HINT =
  "Call discord_list_channels once, then use an allowed name. Do not try other names or ids.";

export function isChannelId(ref: string): boolean {
  return CHANNEL_ID_PATTERN.test(ref);
}

export interface Eligibility {
  /** The channel type is one that can be added (ELIGIBLE_TYPES). */
  typeOk: boolean;
  /** The bot can view the channel and read its history. */
  permissionsOk: boolean;
}

/** The facts that decide whether a channel can be added. Shared by discovery and verification. */
export function eligibilityOf(channel: ChannelSnapshot): Eligibility {
  return {
    typeOk: ELIGIBLE_TYPES.includes(channel.type),
    permissionsOk: channel.botCanView && channel.botCanReadHistory,
  };
}

/** Public when everyone can view the channel, restricted otherwise. */
export function visibilityOf(channel: ChannelSnapshot): Exclude<Visibility, "unknown"> {
  return channel.everyoneCanView ? "public" : "restricted";
}

/** Why a discovered channel cannot be added, or null when it can (check 3 and 5 of the verifier). */
export function ineligibilityReason(channel: ChannelSnapshot): string | null {
  if (channel.type === "forum") return "forum channels are not supported in v0.1";
  const { typeOk, permissionsOk } = eligibilityOf(channel);
  if (!typeOk) return "this channel type cannot be added";
  if (!permissionsOk) return "the bot cannot view or read the history of this channel";
  return null;
}

/** Lowercase, trimmed, no leading `#`. */
export function normalizeName(name: string): string {
  return name.trim().replace(/^#/, "").toLowerCase();
}

function typeLabel(type: ChannelType): string {
  return type === "other" ? "an unsupported" : `a ${type}`;
}

function ineligibleTypeMessage(channel: ChannelSnapshot, candidateId: string): string {
  if (channel.type === "thread") {
    return `Channel ${candidateId} is a thread. Threads cannot be added; add the parent channel, which covers its threads.`;
  }
  if (channel.type === "forum") {
    return `Channel ${candidateId} is a forum channel. Forum channels are not supported in v0.1, so they cannot be added. Only text and announcement channels can be added.`;
  }
  return `Channel ${candidateId} is ${typeLabel(channel.type)} channel. Only text and announcement channels can be added.`;
}

interface Failure {
  code: VerificationCode;
  message: string;
}

export function verifyAddition(
  snapshot: GuildSnapshot,
  allowlist: Allowlist,
  candidateId: string,
  cap: number,
  nowMs: number,
): AddVerification {
  const idOk = isChannelId(candidateId);
  const channel =
    snapshot.channels.find((c) => c.id === candidateId && c.guildId === snapshot.guildId) ?? null;
  // Type and permission facts exist only for a channel that is in the guild.
  const eligibility = channel === null ? null : eligibilityOf(channel);
  const typeOk = eligibility !== null && eligibility.typeOk;
  const permissionsOk = eligibility !== null && eligibility.permissionsOk;
  const adult = channel !== null && channel.nsfw;
  const duplicate = allowlist.channels.some((e) => e.id === candidateId);
  const allowedNames = allowlist.channels.map((e) => {
    const live = snapshot.channels.find((c) => c.id === e.id);
    return normalizeName(live?.name ?? e.name);
  });
  const nameClash = channel !== null && allowedNames.includes(normalizeName(channel.name));
  const full = allowlist.channels.length >= cap;

  // A check that did not pass carries its failure. A check that cannot be evaluated (no channel) carries none.
  const check = (id: CheckId, passed: boolean, failure: Failure | null): Check => ({
    check: id,
    passed,
    code: passed ? null : (failure?.code ?? null),
    message: passed ? null : (failure?.message ?? null),
  });

  const checks: Check[] = [
    check("id_format", idOk, idOk ? null : { code: "INVALID_INPUT", message: ID_FORMAT_MESSAGE }),
    check(
      "exists_in_guild",
      channel !== null,
      channel === null
        ? {
            code: "CHANNEL_NOT_FOUND",
            message: `No channel with id ${candidateId} exists in this server. Call discord_discover_channels to get current ids.`,
          }
        : null,
    ),
    check(
      "eligible_type",
      typeOk,
      channel !== null && !typeOk
        ? { code: "CHANNEL_NOT_ELIGIBLE", message: ineligibleTypeMessage(channel, candidateId) }
        : null,
    ),
    check(
      "not_nsfw",
      channel !== null && !adult,
      adult
        ? { code: "CHANNEL_NOT_ELIGIBLE", message: `Channel ${candidateId} is marked NSFW. NSFW channels cannot be added.` }
        : null,
    ),
    check(
      "bot_permissions",
      permissionsOk,
      channel !== null && !permissionsOk
        ? {
            code: "CHANNEL_NOT_ELIGIBLE",
            message: `The bot cannot view or read the history of channel ${candidateId}. The server owner must grant View Channel and Read Message History for it.`,
          }
        : null,
    ),
    check(
      "not_duplicate",
      !duplicate,
      duplicate ? { code: "CHANNEL_DUPLICATE", message: `Channel ${candidateId} is already on the allowlist. Nothing to add.` } : null,
    ),
    check(
      "name_unique",
      channel !== null && !nameClash,
      nameClash
        ? {
            code: "CHANNEL_NAME_COLLISION",
            message: `An allowlisted channel is already named "${channel?.name ?? ""}". Names must be unique on the allowlist, so this channel cannot be added.`,
          }
        : null,
    ),
    check(
      "under_cap",
      !full,
      full
        ? {
            code: "ALLOWLIST_FULL",
            message: `The allowlist already has ${cap} channels, the maximum. Remove one before adding another.`,
          }
        : null,
    ),
  ];

  const failure = checks.find((c) => !c.passed) ?? null;
  const visibility: Exclude<Visibility, "unknown"> = channel === null ? "restricted" : visibilityOf(channel);
  const entry: AllowlistEntry | null =
    failure === null && channel !== null
      ? {
          id: channel.id,
          name: channel.name,
          type: channel.type as Exclude<ChannelType, "voice" | "stage" | "category" | "thread" | "other" | "forum">,
          visibility,
          source: "proposal",
          addedAt: toIso(nowMs),
        }
      : null;

  return {
    checks,
    failure,
    channel,
    visibility,
    entry,
    allowlistCountAfter: allowlist.channels.length + 1,
  };
}

/** Resolves a remove reference: an id, or an allowlist name. Never reads Discord. */
export function resolveRemoval(allowlist: Allowlist, ref: string): RemovalResolution {
  if (isChannelId(ref)) {
    const entry = allowlist.channels.find((e) => e.id === ref);
    return entry ? { kind: "found", entry } : { kind: "absent" };
  }
  const wanted = normalizeName(ref);
  const matches = allowlist.channels.filter((e) => normalizeName(e.name) === wanted);
  const [only] = matches;
  if (only === undefined) return { kind: "absent" };
  if (matches.length > 1) return { kind: "ambiguous", matches };
  return { kind: "found", entry: only };
}

/** Returns a new allowlist. The input is not mutated. */
export function applyChange(allowlist: Allowlist, change: AllowlistChange): Allowlist {
  const channels =
    change.kind === "add"
      ? [...allowlist.channels, change.entry]
      : allowlist.channels.filter((e) => e.id !== change.id);
  return { guildId: allowlist.guildId, channels };
}
