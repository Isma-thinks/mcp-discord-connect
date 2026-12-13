import { describe, expect, it } from "vitest";
import { draftAnnouncementPrompt } from "../../../src/prompts/draft-announcement.js";
import { AppError } from "../../../src/errors.js";

function renderError(args: Record<string, string>): string {
  try {
    draftAnnouncementPrompt.render(args);
  } catch (err) {
    if (err instanceof AppError) return `${err.code}: ${err.message}`;
    throw err;
  }
  throw new Error("expected render to throw");
}

const valid = { purpose: "Announce Saturday game night.", facts: "Date: Saturday 19 Dec\nStart: 20:00 CET" };

describe("draft_announcement prompt", () => {
  it("is named as shipped and has only string arguments", () => {
    expect(draftAnnouncementPrompt.name).toBe("draft_announcement");
    expect(draftAnnouncementPrompt.arguments.map((a) => a.name)).toEqual(["purpose", "facts", "tone", "language"]);
    expect(draftAnnouncementPrompt.arguments.filter((a) => a.required).map((a) => a.name)).toEqual(["purpose", "facts"]);
  });

  it("returns the instruction text with the forbidden-tool rule and the output format", () => {
    const text = draftAnnouncementPrompt.render(valid);
    expect(text).toContain("Do not call any tool for this task.");
    expect(text).toContain("Purpose: Announce Saturday game night.");
    expect(text).toContain("Date: Saturday 19 Dec\nStart: 20:00 CET");
    expect(text).toContain("Write in language: en. Tone: neutral.");
    expect(text).toContain('2. "Open items:" and a bulleted list');
    expect(text).not.toMatch(/\{(purpose|facts|language|tone)\}/);
  });

  it("uses the given tone and language", () => {
    const text = draftAnnouncementPrompt.render({ ...valid, tone: "formal", language: "es" });
    expect(text).toContain("Write in language: es. Tone: formal.");
  });

  it("does not let fact text inject replacement patterns or other placeholders", () => {
    const text = draftAnnouncementPrompt.render({ purpose: "Cost $& {tone}", facts: "Price: $1 and {language}" });
    expect(text).toContain("Purpose: Cost $& {tone}");
    expect(text).toContain("Price: $1 and {language}");
  });

  it("rejects an unknown tone and names the allowed values", () => {
    expect(renderError({ ...valid, tone: "casual" })).toBe('INVALID_INPUT: tone must be one of neutral, friendly, formal (got "casual").');
  });

  it("rejects more than 20 fact lines and lines over 200 characters", () => {
    const many = Array.from({ length: 21 }, (_, i) => `fact ${i}`).join("\n");
    expect(renderError({ ...valid, facts: many })).toContain("INVALID_INPUT: facts must have 1 to 20");
    expect(renderError({ ...valid, facts: "x".repeat(201) })).toContain("at most 200");
  });

  it("requires a purpose of 1 to 300 characters", () => {
    expect(renderError({ ...valid, purpose: "   " })).toContain("INVALID_INPUT: purpose must be 1 to 300");
  });
});
