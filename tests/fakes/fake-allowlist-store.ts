// In-memory AllowlistStore with the same revision rules as the file store. Can simulate a failing write.
import { ABSENT_REVISION, type AllowlistStore, type LoadedAllowlist } from "../../src/domain/ports.js";
import type { Allowlist } from "../../src/domain/types.js";
import { AppError } from "../../src/errors.js";
import { GUILD_ID } from "./fixtures.js";

export class FakeAllowlistStore implements AllowlistStore {
  private allowlist: Allowlist | null;
  private revisionNumber = 0;
  revision: string;
  commitCount = 0;
  /** When set, the next commit throws this error and leaves the state unchanged. */
  failNextCommit: AppError | null = null;

  constructor(initial?: Allowlist) {
    this.allowlist = initial ?? null;
    this.revision = initial ? this.nextRevision() : ABSENT_REVISION;
  }

  private nextRevision(): string {
    this.revisionNumber++;
    return `rev-${this.revisionNumber}`;
  }

  async load(): Promise<LoadedAllowlist> {
    return {
      allowlist: this.allowlist ?? { guildId: GUILD_ID, channels: [] },
      revision: this.revision,
    };
  }

  async commit(next: Allowlist, expectedRevision: string): Promise<void> {
    if (this.failNextCommit) {
      const error = this.failNextCommit;
      this.failNextCommit = null;
      throw error;
    }
    if (expectedRevision !== this.revision) {
      throw new AppError("PROPOSAL_INVALID", "The allowlist changed after this proposal was made. Nothing was changed.");
    }
    this.allowlist = next;
    this.revision = this.nextRevision();
    this.commitCount++;
  }

  /** Simulates an edit made outside the server. */
  externalChange(next: Allowlist): void {
    this.allowlist = next;
    this.revision = this.nextRevision();
  }

  get current(): Allowlist {
    return this.allowlist ?? { guildId: GUILD_ID, channels: [] };
  }
}
