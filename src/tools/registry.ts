// Tool registry: validates input with zod (safeParse), runs the handler, maps errors to tool results, logs one line per call.
import { z } from "zod";
import { AppError, codeOf, sanitizeText, toClientFailure } from "../errors.js";
import type { Logger } from "../logging/logger.js";
import type { AllowlistService } from "../services/allowlist.js";
import type { ServiceContext } from "../services/context.js";
import { fail, ok, type ToolResult } from "./result.js";

export interface ToolDeps {
  ctx: ServiceContext;
  allowlist: AllowlistService;
}

export interface ToolDefinition<S extends z.ZodType = z.ZodType> {
  readonly name: string;
  /** Shipped text, copied from TOOL_DESIGN section 3. Do not edit casually. */
  readonly description: string;
  readonly inputSchema: S;
  handle(input: z.output<S>): Promise<unknown>;
}

export interface ToolListing {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolRegistry {
  list(): ToolListing[];
  /** Returns undefined for an unknown tool name (a protocol error, handled by the server). */
  call(name: string, args: unknown): Promise<ToolResult | undefined>;
}

export interface RegistryDeps {
  logger: Logger;
  now: () => number;
  newRequestId: () => string;
  secrets: readonly string[];
}

/** Client-facing input messages. Unknown parameter names are never echoed (only counted). */
function inputMessage(issue: z.core.$ZodIssue): string {
  if (issue.code === "unrecognized_keys") {
    const count = issue.keys.length;
    return count === 1 ? "unknown parameter not allowed." : `${count} unknown parameters not allowed.`;
  }
  if (issue.code === "invalid_type" && issue.path.length > 0) {
    return `${issue.path.join(".")} has the wrong type.`;
  }
  return issue.message;
}

export function createToolRegistry(defs: readonly ToolDefinition<z.ZodType>[], deps: RegistryDeps): ToolRegistry {
  const byName = new Map(defs.map((d) => [d.name, d]));
  // The input schemas are fixed for the process, so their JSON is built once here, not per ListTools request.
  const listing: ToolListing[] = defs.map((d) => {
    const jsonSchema = z.toJSONSchema(d.inputSchema, { io: "input" }) as Record<string, unknown>;
    delete jsonSchema.$schema;
    return { name: d.name, description: d.description, inputSchema: jsonSchema };
  });

  return {
    list() {
      return listing;
    },

    async call(name, args) {
      const def = byName.get(name);
      if (!def) return undefined;

      const requestId = deps.newRequestId();
      const logger = deps.logger.child({ requestId, tool: name });
      const started = deps.now();
      const finish = (result: ToolResult, outcome: string): ToolResult => {
        logger.info("tool call", { outcome, durationMs: deps.now() - started });
        return result;
      };

      const parsed = def.inputSchema.safeParse(args ?? {});
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const message = issue ? inputMessage(issue) : "invalid input.";
        const failure = toClientFailure(new AppError("INVALID_INPUT", message), deps.secrets, requestId);
        return finish(fail(failure.text), failure.code);
      }

      try {
        const payload = await def.handle(parsed.data);
        return finish(ok(payload), "ok");
      } catch (err) {
        const failure = toClientFailure(err, deps.secrets, requestId);
        if (codeOf(err) === "INTERNAL") {
          // Operator diagnostics go to stderr only (ARCHITECTURE section 6). The client sees the generic text.
          const cause = err instanceof AppError ? err.cause : err;
          const detail = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
          logger.error("unexpected error", {
            request: requestId,
            cause: sanitizeText(detail, deps.secrets),
            stack: err instanceof Error && err.stack ? sanitizeText(err.stack, deps.secrets) : undefined,
          });
        }
        return finish(fail(failure.text), failure.code);
      }
    },
  };
}
