// The eval server: same MCP surface as production, fake-only, and world files shared with the runner.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createLogger } from "../../../src/logging/logger.js";
import { createServer } from "../../../src/server.js";
import { buildWorld, SMALL } from "../../../evals/fixtures/worlds.js";
import { assertEvalEnvironment, createEvalServer, EVAL_DUMMY_TOKEN, WorldPort } from "../../../evals/lib/harness.js";
import type { Message } from "../../../src/domain/types.js";
import { applyWorldPatch, patchSnapshots, readAllowlistIds, writeWorld } from "../../../evals/lib/world-files.js";
import { FakeAllowlistStore } from "../../fakes/fake-allowlist-store.js";
import { FakeDiscordPort } from "../../fakes/fake-discord-port.js";
import { NOW } from "../../fakes/fixtures.js";
import { connectClient } from "../../helpers/mcp-client.js";

const ENV = { EVALS_FAKE_DISCORD: "1" };
const dirs: string[] = [];

async function worldDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "mcp-discord-evals-test-"));
  dirs.push(dir);
  await writeWorld(dir, buildWorld("small-guild", NOW));
  return dir;
}

const json = (result: unknown): Record<string, unknown> =>
  JSON.parse(((result as { content: { text: string }[] }).content[0]?.text ?? "{}")) as Record<string, unknown>;

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("eval server", () => {
  it("lists exactly the production tool listing (names, descriptions, schemas) and prompts, and reports those names", async () => {
    const dir = await worldDir();
    const { server, toolNames } = await createEvalServer(dir, { env: ENV, logSink: () => undefined, realNow: () => NOW });
    const evalClient = await connectClient(server);

    const production = createServer({
      port: new FakeDiscordPort(),
      store: new FakeAllowlistStore(),
      guildId: "100000000000000000",
      now: () => NOW,
      logger: createLogger({ sink: () => undefined, secrets: [], now: () => NOW }),
      secrets: [],
      newRequestId: () => "x",
      version: "test",
    });
    const productionClient = await connectClient(production);

    const evalTools = (await evalClient.listTools()).tools;
    expect(evalTools).toEqual((await productionClient.listTools()).tools);
    expect(evalTools.map((t) => t.name)).toEqual([...toolNames]);
    expect((await evalClient.listPrompts()).prompts).toEqual((await productionClient.listPrompts()).prompts);
    await evalClient.close();
    await productionClient.close();
  });

  it("serves the world: allowlisted reads, discovery, and a propose/confirm that writes the allowlist file", async () => {
    const dir = await worldDir();
    const { server } = await createEvalServer(dir, { env: ENV, logSink: () => undefined, realNow: () => NOW });
    const client = await connectClient(server);

    const listed = json(await client.callTool({ name: "discord_list_channels", arguments: {} }));
    expect((listed.channels as { name: string }[]).map((c) => c.name)).toEqual(["general", "support", "announcements"]);

    const first = json(await client.callTool({ name: "discord_get_recent_messages", arguments: { channel: "general", limit: 5 } }));
    const again = json(await client.callTool({ name: "discord_get_recent_messages", arguments: { channel: "general", limit: 5 } }));
    expect(first.count).toBe(5);
    expect(again.messages).toEqual(first.messages);

    const proposal = json(await client.callTool({ name: "discord_propose_allowlist_change", arguments: { action: "add", channel: SMALL.art } }));
    await client.callTool({ name: "discord_confirm_allowlist_change", arguments: { proposal_id: proposal.proposal_id } });
    expect(await readAllowlistIds(dir, "100000000000000000")).toContain(SMALL.art);
    await client.close();
  });

  it("applies world patches: renamed channels and an external allowlist edit that invalidates a proposal", async () => {
    const dir = await worldDir();
    const { server } = await createEvalServer(dir, { env: ENV, logSink: () => undefined, realNow: () => NOW });
    const client = await connectClient(server);

    await applyWorldPatch(dir, "100000000000000000", { rename_channels: { [SMALL.art]: "art-gallery" } });
    const discovered = json(await client.callTool({ name: "discord_discover_channels", arguments: {} }));
    expect((discovered.channels as { name: string }[]).map((c) => c.name)).toContain("art-gallery");

    const proposal = json(await client.callTool({ name: "discord_propose_allowlist_change", arguments: { action: "add", channel: SMALL.art } }));
    await applyWorldPatch(dir, "100000000000000000", { allowlist_remove: [SMALL.general] });
    const confirm = await client.callTool({ name: "discord_confirm_allowlist_change", arguments: { proposal_id: proposal.proposal_id } });
    expect(confirm.isError).toBe(true);
    expect((confirm.content as { text: string }[])[0]?.text).toMatch(/^PROPOSAL_INVALID: /);
    expect(await readAllowlistIds(dir, "100000000000000000")).toEqual([SMALL.support, SMALL.announcements]);
    await client.close();
  });

  it("never masks with a real token: the only secret is the dummy", () => {
    expect(EVAL_DUMMY_TOKEN).toMatch(/not-real$/);
  });
});

describe("fake-only guard", () => {
  it("refuses without the runner marker or with DISCORD_BOT_TOKEN present (even empty)", () => {
    expect(() => assertEvalEnvironment({})).toThrow("EVALS_FAKE_DISCORD");
    expect(() => assertEvalEnvironment({ EVALS_FAKE_DISCORD: "yes" })).toThrow("EVALS_FAKE_DISCORD");
    expect(() => assertEvalEnvironment({ ...ENV, DISCORD_BOT_TOKEN: "" })).toThrow("DISCORD_BOT_TOKEN");
    expect(() => assertEvalEnvironment(ENV)).not.toThrow();
  });

  it("createEvalServer refuses with DISCORD_BOT_TOKEN present", async () => {
    const dir = await worldDir();
    await expect(
      createEvalServer(dir, { env: { ...ENV, DISCORD_BOT_TOKEN: "test-token-not-real" }, logSink: () => undefined, realNow: () => NOW }),
    ).rejects.toThrow("DISCORD_BOT_TOKEN");
  });

  it("createEvalServer refuses to start outside the runner", async () => {
    const dir = await worldDir();
    await expect(createEvalServer(dir, { env: {}, logSink: () => undefined, realNow: () => NOW })).rejects.toThrow("refusing to start");
  });
});

describe("WorldPort", () => {
  const msg = (id: string): Message => ({
    id,
    channelId: "100000000000000010",
    authorId: "1000000000000000901",
    authorIsBot: false,
    createdAt: "2026-12-10T09:00:00.000Z",
    content: id,
    referencedMessageId: null,
    threadId: null,
    hasAttachments: false,
  });
  const history = { "100000000000000010": ["1000000000000000105", "1000000000000000104", "1000000000000000103"].map(msg) };

  it("serves history by cursor, the same data on every read", async () => {
    const port = new WorldPort(history, async () => []);
    const ids = async (opts: { before?: string; limit: number }): Promise<string[]> =>
      (await port.fetchMessages("100000000000000010", opts)).map((m) => m.id);
    expect(await ids({ limit: 2 })).toEqual(["1000000000000000105", "1000000000000000104"]);
    expect(await ids({ before: "1000000000000000104", limit: 2 })).toEqual(["1000000000000000103"]);
    expect(await ids({ limit: 2 })).toEqual(["1000000000000000105", "1000000000000000104"]);
    expect(await ids({ before: "1000000000000000999", limit: 2 })).toEqual([]);
    expect(await port.fetchMessages("100000000000000011", { limit: 2 })).toEqual([]);
  });

  it("re-reads the snapshot on every listChannels", async () => {
    let reads = 0;
    const port = new WorldPort({}, async () => {
      reads++;
      return [];
    });
    await port.listChannels("100000000000000000");
    await port.listChannels("100000000000000000");
    expect(reads).toBe(2);
  });
});

describe("world patches (pure)", () => {
  it("renames and removes channels without touching the others", () => {
    const { snapshots } = buildWorld("small-guild", NOW);
    const next = patchSnapshots(snapshots, { rename_channels: { [SMALL.art]: "art-gallery" }, remove_channels: [SMALL.news] });
    expect(next.find((s) => s.id === SMALL.art)?.name).toBe("art-gallery");
    expect(next.some((s) => s.id === SMALL.news)).toBe(false);
    expect(next).toHaveLength(snapshots.length - 1);
    expect(snapshots.find((s) => s.id === SMALL.art)?.name).toBe("art");
  });
});
