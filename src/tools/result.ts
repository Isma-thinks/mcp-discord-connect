// Every tool result goes through ok() or fail() (ARCHITECTURE rule 7).
export interface ToolResult {
  [key: string]: unknown;
  isError?: boolean;
  content: { type: "text"; text: string }[];
}

export function ok(payload: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(payload) }] };
}

/** `text` is already "<CODE>: <safe message>" (see toClientFailure). */
export function fail(text: string): ToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}
