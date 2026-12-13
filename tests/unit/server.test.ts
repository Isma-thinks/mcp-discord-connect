// Smoke test: the full MCP surface in-process, over a linked in-memory transport. No Discord, no login.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createLogger } from "../../src/logging/logger.js";
import { createServer } from "../../src/server.js";
import { FakeAllowlistStore } from "../fakes/fake-allowlist-store.js";
import { FakeDiscordPort } from "../fakes/fake-discord-port.js";
import { CH_SUPPORT, GUILD_ID, allowlistOf, channel, entry, makeClock, messageAgo, USER_A } from "../fakes/fixtures.js";

const TOKEN = "test-token-not-real";

async function connect(opts: { pages?: Record<string, ReturnType<typeof messageAgo>[][]> } = {}) {
  const clock = makeClock();
  const port = new FakeDiscordPort({
    snapshots: [channel({ id: CH_SUPPORT, name: "support", parentName: "Help" })],
    pages: opts.pages ?? {},
  });
  const store = new FakeAllowlistStore(allowlistOf(entry(CH_SUPPORT, "support")));
  const server = createServer({
    port,
    store,
    guildId: GUILD_ID,
    now: clock.now,
    logger: createLogger({ sink: () => undefined, secrets: [TOKEN], now: clock.now }),
    secrets: [TOKEN],
    newRequestId: () => "abc123",
    version: "0.1.0-test",
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(clientTransport);
  return { client, port, store, close: () => client.close() };
}

describe("MCP server surface (in-process)", () => {
  it("advertises seven tools and one prompt", async () => {
    const { client, close } = await connect();
    const tools = await client.listTools();
    expect(tools.tools).toHaveLength(7);
    const prompts = await client.listPrompts();
    expect(prompts.prompts.map((p) => p.name)).toEqual(["draft_announcement"]);
    await close();
  });

  it("calls a read tool end to end and returns JSON text", async () => {
    const msgs = [messageAgo(1, 5, { channelId: CH_SUPPORT, authorId: USER_A, content: "How do I join?" })];
    const { client, close } = await connect({ pages: { [CH_SUPPORT]: [msgs] } });
    const result = await client.callTool({ name: "discord_get_recent_messages", arguments: { channel: "support", limit: 5 } });
    const text = (result.content as { type: string; text: string }[])[0]?.text ?? "";
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(text)).toMatchObject({ count: 1, channel: { name: "support" } });
    await close();
  });

  it("returns invalid input as an isError tool result, not a protocol error", async () => {
    const { client, close } = await connect();
    const result = await client.callTool({ name: "discord_get_recent_messages", arguments: { channel: "support", limit: 250 } });
    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0]?.text).toBe("INVALID_INPUT: limit must be between 1 and 100");
    await close();
  });

  it("returns the draft_announcement instructions for valid arguments", async () => {
    const { client, close } = await connect();
    const prompt = await client.getPrompt({
      name: "draft_announcement",
      arguments: { purpose: "Announce game night.", facts: "Date: Saturday" },
    });
    const text = (prompt.messages[0]?.content as { text: string }).text;
    expect(text).toContain("Do not call any tool for this task.");
    await close();
  });

  it("rejects an invalid prompt argument with INVALID_INPUT", async () => {
    const { client, close } = await connect();
    await expect(
      client.getPrompt({ name: "draft_announcement", arguments: { purpose: "x", facts: "y", tone: "casual" } }),
    ).rejects.toThrow("INVALID_INPUT");
    await close();
  });
});
