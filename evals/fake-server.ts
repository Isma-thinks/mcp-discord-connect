// Eval MCP server entry point. Claude Code starts it from the temporary MCP config the runner writes:
//   node evals/.build/evals/fake-server.js --world-dir <case temp dir>
// stdout carries MCP JSON-RPC only; logs go to stderr.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createEvalServer } from "./lib/harness.js";

function worldDirFrom(argv: readonly string[]): string {
  const at = argv.indexOf("--world-dir");
  const dir = at >= 0 ? argv[at + 1] : undefined;
  if (dir === undefined || dir === "") throw new Error("usage: fake-server --world-dir <dir>");
  return dir;
}

async function main(): Promise<void> {
  const { server } = await createEvalServer(worldDirFrom(process.argv), {
    env: process.env,
    logSink: (line) => process.stderr.write(`${line}\n`),
    realNow: () => Date.now(),
  });
  await server.connect(new StdioServerTransport());
}

main().catch((err: unknown) => {
  process.stderr.write(`eval fake server: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
