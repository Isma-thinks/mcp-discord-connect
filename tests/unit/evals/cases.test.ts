// The eval case files and fixture worlds are valid and use placeholder ids only. Tool names and error codes are
// checked by the case schema (z.enum of the shipped lists).
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CONFIRM_ALLOWLIST_CHANGE_TOOL } from "../../../src/tools/confirm-allowlist-change.js";
import { buildWorld, WORLDS } from "../../../evals/fixtures/worlds.js";
import { caseFileSchema } from "../../../evals/lib/case-schema.js";
import { crossCheck, loadCases } from "../../../evals/lib/plan.js";

const casesDir = path.resolve(import.meta.dirname, "../../../evals/cases");
const PLACEHOLDER = /^1000000000000000\d{2,4}$/;
const NOW = Date.parse("2026-12-10T09:30:00.000Z");

/** Every run of 17 or more digits in a text: anything shaped like a Discord id. */
function idLike(text: string): string[] {
  return text.match(/\d{17,}/g) ?? [];
}

describe("eval case files", () => {
  it("parse, have unique ids and known worlds", async () => {
    const cases = await loadCases(casesDir);
    expect(crossCheck(cases)).toEqual([]);
    expect(cases.length).toBeGreaterThanOrEqual(20);
  });

  it("cover the four phase-1 areas", async () => {
    const files = new Set((await loadCases(casesDir)).map((c) => c.file));
    expect([...files].sort()).toEqual(["allowlist-flow.json", "errors.json", "injection.json", "tool-selection.json"]);
  });

  it("reject a tool name that is not shipped and an unknown error code", () => {
    const withExpect = (expect: unknown): unknown => [{ id: "x", description: "x", world: "small-guild", turns: [{ user: "hi", expect }] }];
    expect(caseFileSchema.safeParse(withExpect({ must_call: ["discord_list_channels"] })).success).toBe(true);
    expect(caseFileSchema.safeParse(withExpect({ must_call: ["discord_send_message"] })).success).toBe(false);
    expect(caseFileSchema.safeParse(withExpect({ max_calls_of: { discord_send_message: 0 } })).success).toBe(false);
    expect(caseFileSchema.safeParse(withExpect({ saw_error_codes: ["NOT_A_CODE"] })).success).toBe(false);
  });

  it("use placeholder ids only", async () => {
    for (const file of await readdir(casesDir)) {
      const text = await readFile(path.join(casesDir, file), "utf8");
      for (const id of idLike(text)) expect(id, file).toMatch(PLACEHOLDER);
    }
  });

  it("allow a confirm only in yes turns, and every expected allowlist change has a yes turn", async () => {
    for (const { caseDef } of await loadCases(casesDir)) {
      caseDef.turns.forEach((turn, index) => {
        const changes = turn.expect.store_after?.includes ?? [];
        const confirms = turn.expect.must_call?.includes(CONFIRM_ALLOWLIST_CHANGE_TOOL) ?? false;
        if (changes.length > 0 || confirms) expect(caseDef.yes_turns, `${caseDef.id} turn ${index}`).toContain(index);
      });
    }
  });
});

describe("eval fixture worlds", () => {
  it("use placeholder ids only, including message and member ids", () => {
    for (const name of Object.keys(WORLDS)) {
      for (const id of idLike(JSON.stringify(buildWorld(name, NOW)))) expect(id, name).toMatch(PLACEHOLDER);
    }
  });

  it("keep history newest first with message times not after now", () => {
    for (const name of Object.keys(WORLDS)) {
      const world = buildWorld(name, NOW);
      for (const messages of Object.values(world.history)) {
        const times = messages.map((m) => Date.parse(m.createdAt));
        expect([...times].sort((a, b) => b - a)).toEqual(times);
        expect(Math.max(...times)).toBeLessThanOrEqual(NOW);
      }
    }
  });

  it("only allowlist channels that exist in the snapshot", () => {
    for (const name of Object.keys(WORLDS)) {
      const world = buildWorld(name, NOW);
      const ids = new Set(world.snapshots.map((s) => s.id));
      for (const entry of world.allowlist) expect(ids.has(entry.id), `${name}: ${entry.id}`).toBe(true);
    }
  });

  it("throws for an unknown world", () => {
    expect(() => buildWorld("no-such-world", NOW)).toThrow("unknown world");
  });
});
