// Error codes and client-safe sanitization (ARCHITECTURE section 6).
import { redactSecrets } from "./logging/logger.js";

/** Every error code the server can return, in ARCHITECTURE section 6 order. */
export const ERROR_CODES = [
  "INVALID_INPUT",
  "CONFIG_INVALID",
  "CHANNEL_NOT_ALLOWED",
  "CHANNEL_AMBIGUOUS",
  "CHANNEL_NOT_FOUND",
  "CHANNEL_NOT_ELIGIBLE",
  "CHANNEL_DUPLICATE",
  "CHANNEL_NAME_COLLISION",
  "ALLOWLIST_FULL",
  "CONFIRMATION_REQUIRED",
  "PROPOSAL_INVALID",
  "ALLOWLIST_WRITE_FAILED",
  "ACCESS_DENIED",
  "PERMISSION_DENIED",
  "RATE_LIMITED",
  "DISCORD_UNAVAILABLE",
  "INTERNAL",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];
/** `message` is safe for the MCP client. `cause` is kept for stderr logging and never serialized. */
export class AppError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AppError";
    this.code = code;
  }
}

/** The error code of a thrown value. Anything that is not an AppError is INTERNAL. */
export function codeOf(err: unknown): ErrorCode {
  return err instanceof AppError ? err.code : "INTERNAL";
}

/** The reason to log for a thrown value: the AppError message, or a fixed phrase for anything else. */
export function reasonOf(err: unknown): string {
  return err instanceof AppError ? err.message : "unexpected error";
}

/** A CONFIG_INVALID error: startup configuration, or an allowlist file that cannot be used. */
export function configInvalid(message: string, cause?: unknown): AppError {
  return new AppError("CONFIG_INVALID", message, { cause });
}

const LOCAL_PATH = /(?:[A-Za-z]:\\|\/)[^\s"']+/g;

/** Removes secrets, then local file paths. Used for every text that leaves the process. */
export function sanitizeText(text: string, secrets: readonly string[]): string {
  return redactSecrets(text, secrets).replace(LOCAL_PATH, "[LOCAL_PATH]");
}

export interface ClientFailure {
  code: ErrorCode;
  /** The text sent to the client: "<CODE>: <safe message>". */
  text: string;
}

/** Maps any thrown value to a client-safe failure. Unknown errors become INTERNAL with a request id. */
export function toClientFailure(err: unknown, secrets: readonly string[], requestId: string): ClientFailure {
  if (err instanceof AppError && err.code !== "INTERNAL") {
    return { code: err.code, text: `${err.code}: ${sanitizeText(err.message, secrets)}` };
  }
  return {
    code: "INTERNAL",
    text: `INTERNAL: Internal error. See server stderr for request id ${requestId}. Report this to the server owner.`,
  };
}

const ERROR_CODE_SET: ReadonlySet<string> = new Set(ERROR_CODES);

/**
 * The inverse of toClientFailure's text format: the code of a "<CODE>: <message>" text, or null. A client may wrap
 * the text ("Error: CODE: ...", an XML-like tag, "MCP error -32602: CODE: ..."), so the first "CODE: " anywhere in
 * the text counts, but only for the codes above, so ordinary capitalized words never match.
 */
export function parseClientFailure(text: string): ErrorCode | null {
  for (const match of text.matchAll(/\b([A-Z][A-Z_]+): /g)) {
    const code = match[1];
    if (code !== undefined && ERROR_CODE_SET.has(code)) return code as ErrorCode;
  }
  return null;
}
