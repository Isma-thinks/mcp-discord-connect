// ARCHITECTURE section 5 (read-only guarantee): every DiscordPort method is a read. Checked on the real adapter
// and on the fake. Only the object's shape is inspected; no client method is called and nothing logs in.
import { describe, expect, it } from "vitest";
import { createDiscordPort } from "../../../src/discord/adapter.js";
import { GUILD_ID } from "../../fakes/fixtures.js";
import { FakeDiscordPort } from "../../fakes/fake-discord-port.js";

type DiscordClient = Parameters<typeof createDiscordPort>[0];

const READ_PREFIX = /^(list|fetch|get)[A-Z]/;
const WRITE_WORDS = /^(send|edit|delete|create|update|add|remove|ban|kick|set|pin)/;

function methodsOf(port: object): string[] {
  return Object.keys(port).filter((k) => typeof (port as Record<string, unknown>)[k] === "function");
}

describe("DiscordPort is read-only", () => {
  it("the adapter exposes only list, fetch and get methods", () => {
    const port = createDiscordPort({} as DiscordClient, GUILD_ID);
    const methods = methodsOf(port);
    expect(methods.sort()).toEqual(["fetchMessages", "listChannels"]);
    for (const name of methods) {
      expect(name).toMatch(READ_PREFIX);
      expect(name).not.toMatch(WRITE_WORDS);
    }
  });

  it("the fake port follows the same rule", () => {
    const methods = Object.getOwnPropertyNames(FakeDiscordPort.prototype).filter((n) => n !== "constructor");
    for (const name of methods) {
      expect(name.startsWith("list") || name.startsWith("fetch") || name === "fetchCount").toBe(true);
    }
  });
});
