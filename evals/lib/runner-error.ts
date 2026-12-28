// The one format for runner failures (setup, hooks, I/O) that end a case as errored.
import { sanitizeText } from "../../src/errors.js";

/**
 * "runner error: <message>" ("<name>: <message>" for an Error subclass such as TypeError), with local paths masked
 * (as in client-facing errors), at most 500 characters.
 */
export function runnerErrorReason(err: unknown): string {
  const raw = !(err instanceof Error) ? String(err) : err.name === "Error" ? err.message : `${err.name}: ${err.message}`;
  // The eval environment holds no secret to redact; the dummy token is not a secret.
  return `runner error: ${sanitizeText(raw, [])}`.slice(0, 500);
}
