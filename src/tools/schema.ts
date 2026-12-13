// Shared input-schema builders for the tools. Client-facing messages are kept exactly as the tools shipped them.
import { z } from "zod";

/** A channel reference (an id or a name): trimmed, 1 to 100 characters. `name` labels the length message. */
export function channelRefSchema(opts: { name?: string; describe?: string } = {}) {
  const label = opts.name ?? "channel";
  const message = `${label} must be 1 to 100 characters`;
  const base = z.string().trim().min(1, { error: message }).max(100, { error: message });
  return opts.describe === undefined ? base : base.describe(opts.describe);
}

/** A whole number with inclusive bounds and a default. Messages name the parameter and its range. */
export function boundedInt(opts: { name: string; min: number; max: number; def: number; describe: string }) {
  const { name, min, max, def, describe } = opts;
  const range = `between ${min} and ${max}`;
  return z
    .int({ error: `${name} must be a whole number ${range}` })
    .min(min, { error: `${name} must be ${range}` })
    .max(max, { error: `${name} must be ${range}` })
    .default(def)
    .describe(describe);
}
