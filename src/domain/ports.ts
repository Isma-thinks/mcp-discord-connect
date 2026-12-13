// The only I/O contracts the services depend on. Read methods only for Discord (ARCHITECTURE rule 10).
import type { Allowlist, ChannelSnapshot, Message } from "./types.js";

export interface DiscordPort {
  listChannels(guildId: string): Promise<ChannelSnapshot[]>;
  /** One page of messages, newest first. `before` is an exclusive message id cursor. */
  fetchMessages(channelId: string, opts: { before?: string; limit: number }): Promise<Message[]>;
}

/** Revision of an allowlist file that does not exist yet. */
export const ABSENT_REVISION = "absent";

export interface LoadedAllowlist {
  allowlist: Allowlist;
  /** Opaque token identifying the file content. ABSENT_REVISION when the file does not exist. */
  revision: string;
}

export interface AllowlistStore {
  /** Empty allowlist (revision "absent") if the file does not exist. Throws CONFIG_INVALID if the file is corrupt. */
  load(): Promise<LoadedAllowlist>;
  /** Atomic. Throws PROPOSAL_INVALID if the file changed since expectedRevision, ALLOWLIST_WRITE_FAILED on I/O errors. */
  commit(next: Allowlist, expectedRevision: string): Promise<void>;
}
