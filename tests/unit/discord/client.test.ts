import { describe, expect, it } from "vitest";
import { createDiscordClient } from "../../../src/discord/client.js";

describe("discord client cache", () => {
  it("keeps no message bodies in the message cache", () => {
    const makeCache = createDiscordClient().options.makeCache;
    if (!makeCache) throw new Error("the client sets no makeCache factory");
    // The factory reads the manager's name; a MessageManager cache is sized to 0 and drops every set.
    const cache = makeCache({ name: "MessageManager" } as never, undefined as never, {} as never) as unknown as Map<
      string,
      unknown
    >;
    cache.set("100000000000000001", { content: "not retained" });
    expect(cache.size).toBe(0);
  });
});
