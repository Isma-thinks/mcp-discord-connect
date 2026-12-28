import { describe, expect, it } from "vitest";
import { draftAnnouncementPrompt } from "../../../src/prompts/draft-announcement.js";
import { createPromptRegistry, SHIPPED_PROMPTS, type PromptDefinition } from "../../../src/prompts/registry.js";

describe("prompt registry", () => {
  it("ships draft_announcement first, with unique names", () => {
    const names = SHIPPED_PROMPTS.map((p) => p.name);
    expect(names[0]).toBe("draft_announcement");
    expect(new Set(names).size).toBe(names.length);
  });

  it("lists name, description and arguments of each prompt in registration order", () => {
    const registry = createPromptRegistry();
    expect(registry.list()).toEqual(
      SHIPPED_PROMPTS.map((p) => ({ name: p.name, description: p.description, arguments: [...p.arguments] })),
    );
  });

  it("finds a prompt by name and renders it the same as the module", () => {
    const registry = createPromptRegistry();
    const args = { purpose: "Announce game night.", facts: "Date: Saturday" };
    expect(registry.get("draft_announcement")?.render(args)).toBe(draftAnnouncementPrompt.render(args));
  });

  it("returns undefined for an unknown name", () => {
    expect(createPromptRegistry().get("weekly_summary_typo")).toBeUndefined();
  });

  it("accepts a second prompt without other changes", () => {
    const second: PromptDefinition = {
      name: "second_prompt",
      description: "Test prompt.",
      arguments: [],
      render: () => "text",
    };
    const registry = createPromptRegistry([draftAnnouncementPrompt, second]);
    expect(registry.list().map((p) => p.name)).toEqual(["draft_announcement", "second_prompt"]);
    expect(registry.get("second_prompt")?.render({})).toBe("text");
  });
});
