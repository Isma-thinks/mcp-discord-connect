// Prompt registry: the one list of MCP prompts the server advertises, and rendering by name.
// Each prompt module validates its own string arguments and throws INVALID_INPUT (an AppError) on bad input.
import { draftAnnouncementPrompt } from "./draft-announcement.js";

export interface PromptArgument {
  name: string;
  description: string;
  required: boolean;
}

export interface PromptDefinition {
  readonly name: string;
  readonly description: string;
  readonly arguments: readonly PromptArgument[];
  /** Validates the string arguments and returns the instruction text. Throws AppError INVALID_INPUT. */
  render(args: Readonly<Record<string, string | undefined>>): string;
}

export interface PromptListing {
  name: string;
  description: string;
  arguments: PromptArgument[];
}

export interface PromptRegistry {
  /** Prompts in a fixed order, for prompts/list. */
  list(): PromptListing[];
  /** The definition for prompts/get, or undefined for an unknown name (a protocol error, handled by the server). */
  get(name: string): PromptDefinition | undefined;
}

/** Every shipped prompt, in listing order. Adding a prompt means adding it here. */
export const SHIPPED_PROMPTS: readonly PromptDefinition[] = [draftAnnouncementPrompt];

export function createPromptRegistry(prompts: readonly PromptDefinition[] = SHIPPED_PROMPTS): PromptRegistry {
  const byName = new Map(prompts.map((p) => [p.name, p]));
  const listing: PromptListing[] = prompts.map((p) => ({
    name: p.name,
    description: p.description,
    arguments: p.arguments.map((a) => ({ ...a })),
  }));
  return {
    list() {
      return listing;
    },
    get(name) {
      return byName.get(name);
    },
  };
}
