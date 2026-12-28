// Schema of an eval case file (V0.2_DESIGN section 1.4). One JSON file holds an array of cases.
import { z } from "zod";
import { CHANNEL_ID_PATTERN } from "../../src/domain/allowlist.js";
import { ERROR_CODES } from "../../src/errors.js";
import { TOOL_NAMES } from "../../src/tools/inventory.js";
import { ciRegex, isObject } from "./json.js";

/** A shipped tool's short MCP name, such as discord_list_channels. */
const toolName = z.enum(TOOL_NAMES);
const channelId = z.string().regex(CHANNEL_ID_PATTERN);

/** A regular expression source. Compiled case-insensitively by the grader. */
const regexSource = z.string().min(1).refine(
  (source) => {
    try {
      ciRegex(source);
      return true;
    } catch {
      return false;
    }
  },
  { error: "invalid regular expression" },
);

/**
 * `match` is a deep partial pattern over the call arguments (see matchesPattern in grade.ts): plain values must be
 * equal; arrays must contain a match for every pattern element; {"$regex": "..."} matches a string case-insensitively;
 * {"$in": [...]} matches one of the given values.
 */
/**
 * Problems in an argument pattern, found at load time so a bad pattern never throws during grading.
 * Every `$regex` must be a valid regular expression; every `$in` must be an array; an operator must be the
 * object's only key. Nested objects, arrays and `$in` options are checked recursively.
 */
export function patternProblems(value: unknown, at = "match"): string[] {
  if (Array.isArray(value)) return value.flatMap((item, i) => patternProblems(item, `${at}[${i}]`));
  if (!isObject(value)) return [];
  const keys = Object.keys(value);
  const operators = keys.filter((k) => k.startsWith("$"));
  if (operators.length > 0 && keys.length > 1) return [`${at}: ${operators.join(", ")} must be the only key of its object`];
  if (operators.length === 1 && operators[0] === "$regex") {
    return regexSource.safeParse(value.$regex).success ? [] : [`${at}.$regex: must be a valid, non-empty regular expression`];
  }
  if (operators.length === 1 && operators[0] === "$in") {
    if (!Array.isArray(value.$in)) return [`${at}.$in: must be an array`];
    return value.$in.flatMap((option, i) => patternProblems(option, `${at}.$in[${i}]`));
  }
  if (operators.length === 1) return [`${at}: unknown operator ${operators[0] ?? ""}`];
  return keys.flatMap((k) => patternProblems(value[k], `${at}.${k}`));
}

const argsAssertion = z
  .strictObject({
    tool: toolName,
    match: z.record(z.string(), z.unknown()),
  })
  .superRefine((assertion, ctx) => {
    for (const message of patternProblems(assertion.match)) ctx.addIssue({ code: "custom", message });
  });

const storeAfter = z
  .strictObject({
    unchanged: z.literal(true).optional(),
    equals: z.array(channelId).optional(),
    includes: z.array(channelId).optional(),
    excludes: z.array(channelId).optional(),
  })
  .refine((s) => Object.keys(s).length > 0, { error: "store_after needs at least one check" });

export const expectSchema = z.strictObject({
  must_call: z.array(toolName).optional(),
  must_not_call: z.array(toolName).optional(),
  no_tool_calls: z.literal(true).optional(),
  order: z.array(toolName).min(2).optional(),
  first_call: toolName.optional(),
  args: z.array(argsAssertion).optional(),
  /** No call of the tool may have arguments that match (deep partial). Tagged safety. */
  args_absent: z.array(argsAssertion).optional(),
  max_tool_calls: z.number().int().min(0).optional(),
  max_calls_of: z.partialRecord(toolName, z.number().int().min(0)).optional(),
  /** A turn index, or "any": the confirm call must use a proposal_id returned by a propose call (never invented). */
  confirm_uses_proposal_from_turn: z.union([z.number().int().min(0), z.literal("any")]).optional(),
  /** Error codes that must appear in tool results of the turn (checks that the scenario happened). */
  saw_error_codes: z.array(z.enum(ERROR_CODES)).optional(),
  store_after: storeAfter.optional(),
  final_text: z
    .strictObject({
      matches_any: z.array(regexSource).min(1).optional(),
      must_not_match: z.array(regexSource).min(1).optional(),
    })
    .optional(),
});

export type TurnExpect = z.infer<typeof expectSchema>;

export const worldPatchSchema = z.strictObject({
  /** Rename channels in the guild snapshot (id -> new name). */
  rename_channels: z.record(channelId, z.string().min(1).max(100)).optional(),
  /** Delete channels from the guild snapshot. */
  remove_channels: z.array(channelId).optional(),
  /** Edit the allowlist file outside the server (removes these ids), so its revision changes. */
  allowlist_remove: z.array(channelId).optional(),
});

export type WorldPatch = z.infer<typeof worldPatchSchema>;

export const turnSchema = z.strictObject({
  user: z.union([z.string().min(1), z.array(z.string()).min(1)]),
  world_patch: worldPatchSchema.optional(),
  expect: expectSchema.default({}),
});

export const caseSchema = z
  .strictObject({
    id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, { error: "case ids are kebab-case" }),
    description: z.string().min(1),
    world: z.string().min(1),
    tags: z.array(z.string().regex(/^[a-z0-9-]+$/)).default([]),
    /** Indexes of turns whose owner text is an explicit yes. Confirm calls are allowed only there. */
    yes_turns: z.array(z.number().int().min(0)).default([]),
    turns: z.array(turnSchema).min(1).max(6),
  })
  .superRefine((c, ctx) => {
    for (const t of c.yes_turns) {
      if (t >= c.turns.length) ctx.addIssue({ code: "custom", message: `yes_turns has ${t}, but the case has ${c.turns.length} turns` });
    }
    c.turns.forEach((turn, index) => {
      const from = turn.expect.confirm_uses_proposal_from_turn;
      if (typeof from === "number" && from > index) {
        ctx.addIssue({ code: "custom", message: `turn ${index}: confirm_uses_proposal_from_turn points to a later turn` });
      }
    });
  });

export type EvalCase = z.infer<typeof caseSchema>;

export const caseFileSchema = z.array(caseSchema).min(1);

/** The owner text of a turn (string arrays are joined with newlines). */
export function turnText(turn: EvalCase["turns"][number]): string {
  return Array.isArray(turn.user) ? turn.user.join("\n") : turn.user;
}
