import { describe, expect, it } from "vitest";
import { mapChannelType, sortChannels, toChannelSnapshot, toMessage, DISCORD_CHANNEL, type RawChannel } from "../../../src/discord/mapping.js";
import { CH_SUPPORT, GUILD_ID, USER_A } from "../../fakes/fixtures.js";

const raw = (overrides: Partial<RawChannel>): RawChannel => ({
  id: CH_SUPPORT,
  guildId: GUILD_ID,
  name: "support",
  type: DISCORD_CHANNEL.GUILD_TEXT,
  parentName: "Help",
  parentPosition: 1,
  position: 0,
  nsfw: false,
  botCanView: true,
  botCanReadHistory: true,
  everyoneCanView: true,
  ...overrides,
});

describe("channel mapping (raw discord.js shape -> domain)", () => {
  it("maps Discord channel type numbers to domain types", () => {
    expect(mapChannelType(0)).toBe("text");
    expect(mapChannelType(5)).toBe("announcement");
    expect(mapChannelType(15)).toBe("forum");
    expect(mapChannelType(2)).toBe("voice");
    expect(mapChannelType(13)).toBe("stage");
    expect(mapChannelType(4)).toBe("category");
    expect(mapChannelType(11)).toBe("thread");
    expect(mapChannelType(12)).toBe("thread");
    expect(mapChannelType(10)).toBe("thread");
    expect(mapChannelType(999)).toBe("other");
  });

  it("carries permission facts and NSFW into the snapshot", () => {
    const snap = toChannelSnapshot(raw({ nsfw: true, everyoneCanView: false, botCanReadHistory: false }));
    expect(snap).toMatchObject({ type: "text", nsfw: true, everyoneCanView: false, botCanReadHistory: false, parentName: "Help" });
  });

  it("sorts by parent category position, then channel position", () => {
    const sorted = sortChannels([
      raw({ id: "a", parentPosition: 2, position: 0 }),
      raw({ id: "b", parentPosition: 1, position: 5 }),
      raw({ id: "c", parentPosition: 1, position: 1 }),
    ]).map((c) => c.id);
    expect(sorted).toEqual(["c", "b", "a"]);
  });
});

describe("message mapping", () => {
  it("normalizes a raw message, with null content becoming an empty string", () => {
    const msg = toMessage({
      id: "100000000000000910",
      channelId: CH_SUPPORT,
      createdAt: "2026-12-09T18:04:11.000Z",
      content: null,
      authorId: USER_A,
      authorIsBot: false,
      referencedMessageId: null,
      threadId: null,
      hasAttachments: true,
    });
    expect(msg).toMatchObject({ content: "", hasAttachments: true, authorId: USER_A });
  });
});
