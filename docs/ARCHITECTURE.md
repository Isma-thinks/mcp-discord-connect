# discord-mcp-propio: Architecture

Status: draft v0.1. Owner: community maintainer. Language of code and docs: English.

This document is the contract the implementation must follow. Where it says MUST, the code reviewer checks it. Open questions are collected in section 11.

---

## 1. Scope and non-goals (v0.1)

### In scope

A local MCP server, launched by an MCP client (Claude Code, Claude Desktop, or any stdio-capable client), that lets the community owner **read** their Discord server:

- `discord_list_channels`: list the channels the server is allowed to read (name, id, type, parent category).
- `discord_get_recent_messages`: return a bounded page of recent messages from one allowed channel.
- `discord_channel_activity_stats`: message counts over a time window (totals, per day, unique authors, top authors by message count, thread-to-channel activity if available). Requires paginated history fetch.
- `discord_find_unanswered_questions`: scan one or more support channels and return messages that look like questions and have no reply in the window.
- Drafting of announcements is **not a tool**. It is an MCP prompt template (`draft_announcement`) that takes facts and returns instructions. The model writes the text; the server writes nothing to Discord.

### Non-goals (v0.1)

- **No write operations.** No send, edit, delete, pin, react, role, permission, channel, or member changes. No webhooks.
- **No DM or group DM access.** Ever. Direct-message channels are rejected by the adapter.
- **No moderation tools**, no member lists or member PII beyond what message authors already expose, no presence or voice data.
- **No gateway event streaming.** The server does not react to live events; every tool call is a pull.
- **No persistence.** No database, no cache on disk, no analytics history. Each call is stateless.
- **No multi-guild support.** One guild per server process (see ADR-0003 consequences). Multi-guild is a v0.2 question.
- **No hosting.** Runs locally over stdio only. No HTTP/SSE transport.
- **No npm publication in v0.1.** Distributed as a git repository, installed by cloning and building.
- **No bundled copy of or derivation from `@taeraekim/discord-mcp`.** We only use its public tool list as a negative reference for scope.

---

## 2. Layered structure

```
+---------------------------------------------------------------+
| Transport and bootstrap  (src/index.ts, src/server.ts)        |
|   stdio transport, McpServer creation, lifecycle              |
+---------------------------------------------------------------+
| Tool registry           (src/tools/)                          |
|   tool definitions: name, description, zod schema, handler    |
|   argument validation, result/error mapping (MCP isError)     |
+---------------------------------------------------------------+
| Application services    (src/services/)                       |
|   use cases: orchestrate port calls + domain functions        |
|   depends on DiscordPort interface, never on discord.js       |
+-------------------------------+-------------------------------+
| Domain / analysis (pure)      | Discord adapter (ONLY        |
| (src/domain/)                 | discord.js importer)         |
|   types, stats, question      | (src/discord/)               |
|   detection, output shaping   |   implements DiscordPort     |
|   NO I/O, NO discord imports  |   maps raw -> domain types   |
+-------------------------------+-------------------------------+
| Cross-cutting: config (src/config/), logging (src/logging/),  |
| errors (src/errors.ts)                                        |
+---------------------------------------------------------------+
```

Dependency direction (arrows mean "may import"):

- `tools` -> `services`, `config`, `logging`, `errors`, `domain` (types only for schemas)
- `services` -> `domain`, `errors`, `logging`, and the `DiscordPort` **type** from `domain/ports.ts`
- `discord` -> `domain` (types), `errors`, `logging`, `config`, and `discord.js`
- `domain` -> nothing outside `domain` (and the standard library, if needed)
- `server.ts` / `index.ts` are the only composition root: they wire the concrete adapter into services.

Forbidden edges are listed as rules in section 10.

### Responsibilities by layer

| Layer | Responsibility | Must not |
|---|---|---|
| Transport/bootstrap | Read config, build the logger, create the adapter, create `McpServer`, register tools, connect stdio, handle SIGINT/SIGTERM and logout the Discord client | Contain business logic; write to stdout |
| Tool registry | Describe each tool (name, description, zod input schema), validate input, call the service, shape the result or error | Call discord.js or the adapter directly |
| Services | Implement each use case as a function over `DiscordPort` plus domain functions; enforce the page budget and time window | Know about MCP or discord.js |
| Domain | Pure transformations on normalized message data | Perform I/O, read the clock (time is passed in), read env |
| Discord adapter | Implement `DiscordPort` with discord.js v14; check channel type and guild membership; map raw objects to domain types; translate Discord API errors to `AppError` | Leak discord.js types outside `src/discord/` |
| Config | Parse and validate environment variables with zod; expose an immutable `Config` | Log values of secrets |
| Logging | Structured logger writing to stderr; redaction | Write to stdout |
| Errors | Error classes with stable codes; sanitization helper | Carry the token or raw message content |

---

## 3. Directory layout

```
discord-mcp-propio/
├─ package.json              name, bin, engines (node >=20.x, see OQ-2), scripts
├─ tsconfig.json             strict, NodeNext module resolution, outDir dist/
├─ vitest.config.ts
├─ eslint.config.js          lint rules that enforce section 10 (no-console, import restrictions)
├─ .env.example              variable names with empty values, never a real token
├─ .gitignore                .env, dist/, node_modules/
├─ README.md                 install, Discord app setup, client configuration
├─ CHANGELOG.md              Keep a Changelog format
├─ SECURITY.md               how to report vulnerabilities, token handling
├─ LICENSE
├─ .github/
│  ├─ workflows/ci.yml       install, lint, typecheck, test, build on push and PR
│  └─ dependabot.yml
├─ docs/
│  └─ ARCHITECTURE.md        this file
├─ src/
│  ├─ index.ts               entry point (#!/usr/bin/env node). Loads config, starts server. Only file touching process.stdin/stdout
│  ├─ server.ts              createServer(deps): builds McpServer, registers tools and prompts
│  ├─ errors.ts              AppError, error codes, sanitizeError(err, secrets)
│  ├─ config/
│  │  └─ config.ts           zod schema for env; loadConfig(env): Config
│  ├─ logging/
│  │  └─ logger.ts           createLogger({level, sink, redactor}); writes JSON lines to stderr
│  ├─ tools/
│  │  ├─ registry.ts         ToolDefinition type; registerTools(server, defs, ctx)
│  │  ├─ result.ts           ok(data) / fail(err) -> MCP CallToolResult
│  │  ├─ list-channels.ts    definition for discord_list_channels
│  │  ├─ recent-messages.ts  definition for discord_get_recent_messages
│  │  ├─ activity-stats.ts   definition for discord_channel_activity_stats
│  │  └─ unanswered.ts       definition for discord_find_unanswered_questions
│  ├─ prompts/
│  │  └─ draft-announcement.ts  MCP prompt template (no Discord access)
│  ├─ services/
│  │  ├─ channels.ts         listReadableChannels(port, cfg)
│  │  ├─ history.ts          fetchWindow(port, channelId, window, budget): paginated fetch
│  │  ├─ activity.ts         channelActivityStats(...)  = fetchWindow + domain stats
│  │  └─ questions.ts        findUnansweredQuestions(...) = fetchWindow + domain detection
│  ├─ domain/                PURE. No imports from discord.js, node:fs, node:net, process, Date.now()
│  │  ├─ types.ts           Message, ChannelRef, TimeWindow, ...
│  │  ├─ ports.ts           DiscordPort interface (the only I/O contract)
│  │  ├─ window.ts          window math, bucket keys (takes `now` as argument)
│  │  ├─ stats.ts           computeActivityStats(messages, window, opts)
│  │  ├─ questions.ts       isLikelyQuestion(msg), detectUnanswered(messages, opts)
│  │  └─ output.ts          capMessages / capBytes / excerpt(content, maxChars)
│  └─ discord/              THE ONLY directory allowed to import discord.js
│     ├─ client.ts          createDiscordClient(token): discord.js Client, login, destroy
│     ├─ adapter.ts         createDiscordPort(client, cfg): implements DiscordPort
│     ├─ mapping.ts         raw discord.js Message/Channel -> domain types (pure function of raw shape)
│     └─ errors.ts          map discord.js/REST errors (codes 10003, 50001, 50013, 429) -> AppError
└─ tests/
   ├─ unit/
   │  ├─ domain/             stats, questions, window, output (no mocks needed)
   │  ├─ services/           use cases against FakeDiscordPort
   │  ├─ tools/              schema validation and result mapping
   │  ├─ config/            env parsing, missing or malformed variables
   │  └─ logging/            redaction
   ├─ fakes/
   │  ├─ fake-discord-port.ts   in-memory DiscordPort with scripted pages and errors
   │  └─ fixtures.ts            message factories
   └─ integration/           optional; needs a real test guild; excluded from CI by default
```

Notes:
- `prompts/` is a small addition beyond the requested layers. It is an MCP prompt, not a tool, so it does not add to the tool surface.
- `services/` is the use-case layer. It keeps the tool handlers thin and makes use cases testable with the fake port.

---

## 4. Data flow: one tool call, end to end

Example: `discord_find_unanswered_questions({ channel_ids: ["123"], window_hours: 72, min_age_minutes: 60 })`.

1. **Transport.** The MCP client writes a JSON-RPC `tools/call` message to the server's stdin. The SDK's stdio transport parses it. Nothing is written to stdout except JSON-RPC responses.
2. **Registry, validation.** `registerTools` wraps every handler. The wrapper calls `schema.safeParse(args)` with the tool's zod schema. On failure it returns `fail(new AppError("INVALID_INPUT", ...))` as an `isError` result. This is done by us, not left to the SDK, so the behavior does not depend on SDK version.
3. **Registry, policy.** The wrapper creates a request context: `{ requestId, toolName, logger: child({ requestId, tool }) }`. Channel ids are checked against `cfg.allowedChannelIds` by the service, not by the handler, so the check cannot be skipped by a new tool.
4. **Service.** `findUnansweredQuestions(port, cfg, input, now)` computes the window from `now` (passed in). For each allowed channel it calls `fetchWindow`.
5. **Services, paging.** `fetchWindow` calls `port.fetchMessages(channelId, { before, limit: 100 })` in a loop. It stops when (a) it reaches messages older than the window start, (b) the page budget is exhausted (default 10 pages = 1,000 messages), or (c) the wall-clock budget (default 20 s) expires. If it stopped early it sets `truncated: true` with a reason.
6. **Adapter.** `createDiscordPort` calls `channel.messages.fetch({ limit, before })` through discord.js. Before fetching it verifies `channel.guildId === cfg.guildId` and that the channel type is a text, announcement, forum-post, or thread type under an allowed parent. Anything else throws `AppError("CHANNEL_NOT_ALLOWED")`. `mapping.ts` converts each discord.js `Message` into a domain `Message`: id, channelId, authorId, authorIsBot, createdAt (ISO string), content, referencedMessageId, threadId. Attachments, embeds, reactions, and member objects are dropped.
7. **Domain.** `detectUnanswered(messages, { minAgeMs, now })` is pure. It finds messages that match `isLikelyQuestion` (question mark, or interrogative opening word in English and Spanish), are older than `min_age_minutes`, and have no later message in the same channel or thread that references them or comes from a different human author within the window. Returns a plain array.
8. **Output shaping.** `output.ts` caps the result: at most 50 items, each `content` excerpt at 280 characters, total serialized size at most 32 KB. Truncation is reported in the payload (`{ truncated: true, omitted: n }`), never silent.
9. **Result.** `ok(payload)` returns `{ content: [{ type: "text", text: JSON.stringify(payload) }] }`. Structured output is optional; if used, the same object goes into `structuredContent` with a matching output schema.
10. **Logging.** The logger emits one line on stderr per call: tool name, request id, channel count, pages fetched, message count, duration, outcome. No content, no author ids.
11. **Errors** (any step): an `AppError` or a discord.js error is caught by the registry wrapper, sanitized (section 6), logged at `warn` or `error`, and returned as `isError: true`. The process keeps running.

---

## 5. Security model

### Secrets

- The bot token is read **only** from the environment variable `DISCORD_BOT_TOKEN`. It is never a CLI argument (visible in process listings), never a file path in the repository, never echoed in errors, logs, or tool output.
- The token is held in one place: the `Config` object. The logger's redactor is seeded with the token value and masks it plus any string matching the Discord token shape (three dot-separated base64 segments) and the `Bot ` prefix form.
- `.env` files are git-ignored. `.env.example` contains only variable names. The README shows how to pass the variable through the MCP client's own `env` setting (client-local config), not through a committed file.
- `DISCORD_BOT_TOKEN` missing or empty: the process exits with code 1 and a message naming the variable, never its value.

### Authorization scope

- **Deny by default.** `DISCORD_ALLOWED_CHANNEL_IDS` is required (comma-separated). If absent or empty, startup fails. The bot can see more channels than we allow; we only read the allowlist.
- `DISCORD_GUILD_ID` is required. The adapter rejects any channel whose `guildId` differs. This prevents accidental reads from another server the bot was invited to.
- **No DMs.** The adapter checks `channel.isDMBased()` and `channel.guildId` and refuses non-guild channels. There is no code path that calls `users.createDM` or fetches DM channels.
- Threads are allowed only when their parent channel is on the allowlist.

### Discord permissions (least privilege)

Required for v0.1, and nothing else:

| Permission | Why | Notes |
|---|---|---|
| View Channels (`ViewChannel`) | See allowed channels | Required |
| Read Message History (`ReadMessageHistory`) | Fetch past messages | Required |
| Message Content intent (gateway, privileged) | Message `content` is empty without it for most messages | Needs Developer Portal toggle; approval needed above 100 servers (see OQ-1) |

Explicitly **not** requested: Send Messages, Manage Messages, Manage Channels, Manage Roles, Administrator, Manage Threads, Server Members intent, Presence intent, any voice permission.

Gateway intents used by `new Client(...)`: `Guilds` and `GuildMessages` (non-privileged) and `MessageContent` (privileged). No event listeners are registered in v0.1 (pull model). `GuildMembers` and `GuildPresences` are not requested.

### Read-only guarantee

- No tool calls a write endpoint. The adapter's `DiscordPort` interface exposes only read methods, so a write is not expressible in the service layer.
- A test asserts that `DiscordPort`'s method names all start with `list`, `fetch`, or `get`.
- A lint rule forbids importing `discord.js` write methods by name in the services layer (sending, editing, deleting). See section 10.

### Output and resource limits

- Max messages per call: 100 returned to the client (the page size is 100 for fetches, but results are capped).
- Max excerpt length per message: 280 characters.
- Max serialized payload: 32 KB. Max pages per call: 10. Max wall-clock per call: 20 s.
- Max concurrent Discord requests per process: 1 per channel, with discord.js handling per-route buckets.

### Privacy of user content

- Message content is returned to the MCP client only when a tool needs it (recent messages, unanswered questions). Activity stats return counts only.
- Logs never contain message content, author ids, author names, or the token.
- The README states that tool output is sent to whichever model the MCP client uses, and that server admins should only allowlist channels they are comfortable sharing with that model.

### Supply chain

- Dependencies pinned via lockfile. Dependabot enabled. CI runs `npm audit --omit=dev` (fail on high). CodeQL on push. Secret scanning and push protection enabled on the GitHub repository.

---

## 6. Error model

### Internal error type

```ts
// src/errors.ts (shape, not final code)
type ErrorCode =
  | "INVALID_INPUT"        // zod validation failed
  | "CONFIG_INVALID"       // startup only; never reaches a tool call
  | "CHANNEL_NOT_ALLOWED"  // not in allowlist, DM, or other guild
  | "CHANNEL_NOT_FOUND"    // Discord 10003 Unknown Channel
  | "ACCESS_DENIED"        // Discord 50001 Missing Access
  | "PERMISSION_DENIED"    // Discord 50013 Missing Permissions
  | "RATE_LIMITED"         // 429 after discord.js retries exhausted
  | "DISCORD_UNAVAILABLE"  // 5xx or network failure
  | "BUDGET_EXCEEDED"      // page or time budget hit (returned as success with truncated=true, not an error)
  | "INTERNAL";            // bug; message is generic
```

`AppError` carries `code`, a human-readable `message` safe for the client, and an optional `cause` that is never serialized.

### Mapping to MCP tool results

- Every tool handler result goes through `ok` or `fail` in `tools/result.ts`.
- `fail(err)` returns `{ isError: true, content: [{ type: "text", text: "<CODE>: <safe message>" }] }`.
- Errors are **tool results**, not JSON-RPC protocol errors. Protocol errors are reserved for unknown tool names and malformed JSON-RPC, which the SDK handles.
- Budget exhaustion is **not** an error: the call returns partial data with `truncated: true` and a `reason`.

### Sanitization

`sanitizeError(err, secrets)`:
1. Takes `err.message` or the `AppError.message`, never a stack trace or `cause` in the client-facing text.
2. Replaces every occurrence of the token and any token-shaped string with `[REDACTED]`.
3. For `INTERNAL`, returns the fixed text "Internal error. See server stderr for request id <id>." The stack goes to stderr only.
4. Discord REST errors: the `code` and `message` fields are mapped to our codes; the raw request object (which contains headers including `Authorization`) is never forwarded.

### Process-level

- `unhandledRejection` and `uncaughtException` are caught in `index.ts`, logged via the redacted logger, and the process exits with code 1. A tool error never kills the process; only startup or a true crash does.
- On SIGINT/SIGTERM: stop accepting calls, `client.destroy()`, exit 0.

---

## 7. Testability

| Layer | Test type | Dependencies | Notes |
|---|---|---|---|
| `domain/` | Unit, pure | None | Property-style tests for window math and question detection; time always injected |
| `services/` | Unit | `FakeDiscordPort` | Checks paging, budgets, allowlist enforcement, truncation flags |
| `tools/` | Unit | Services stubbed or faked | Zod validation, `ok`/`fail` mapping, no token in error text |
| `config/` | Unit | Plain objects as env | Missing, empty, malformed values; token never in error message |
| `logging/` | Unit | In-memory sink | Redaction of token and token-shaped strings; no stdout writes |
| `discord/` | Unit with **fake discord.js client** | Hand-built objects matching the used subset of the discord.js shape | Mapping and channel checks; error translation table |
| `discord/` | Integration (optional) | Real test guild and bot | Run locally with a `.env.test`, never in default CI |
| `index.ts` / `server.ts` | Smoke | In-process `Client` from `@modelcontextprotocol/sdk` with linked in-memory transport | Lists tools, calls one tool against the fake port |

### FakeDiscordPort

`DiscordPort` is a small interface in `domain/ports.ts`:

```ts
interface DiscordPort {
  listChannels(guildId: string): Promise<ChannelRef[]>;
  fetchMessages(channelId: string, opts: { before?: string; limit: number }): Promise<Message[]>;
}
```

The fake is a class with a script: `pages: Record<channelId, Message[][]>` and `errors: Record<channelId, AppError>`. It records calls so tests can assert on page counts. No network, no timers.

### discord.js fakes

The adapter is tested by passing a stub object with only the methods it uses (`channels.fetch`, `messages.fetch`, `guildId`, `isDMBased()`, `type`). Tests must not import `discord.js` classes to build objects; they build plain objects shaped like the raw payload. This keeps tests fast and avoids a live login.

### Coverage gate

- Domain and services: 90% line coverage in CI.
- Overall: no gate in v0.1, to avoid gaming. Revisit at v0.2.

---

## 8. Versioning and release plan

- **Semver.** Starts at `0.1.0`. While `0.x`, a minor bump may include breaking changes to tool names or schemas; this is documented in the CHANGELOG. `1.0.0` is cut when tool names and output shapes are considered stable.
- **Tool names are API.** Renaming a tool or removing a field from its output is a breaking change.
- **CHANGELOG.md** in Keep a Changelog format, with an `Unreleased` section updated in each PR. Sections: Added, Changed, Deprecated, Removed, Fixed, Security.
- **Git tags** `vX.Y.Z` on `main`. A GitHub Release is created from the tag with the changelog section as notes.
- **CI on push and PR** (`.github/workflows/ci.yml`): Node matrix (the minimum supported version and the current LTS), `npm ci`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm audit --omit=dev`. Integration tests are not run.
- **npm publication: not in v0.1.** Planned for a later release, with `npm publish --provenance` from a tagged workflow, a `files` allowlist in `package.json`, and a smoke test of `npx` in CI. Until then, install by cloning and running `npm run build`.
- **Pre-release checklist** (manual): secrets scan of the diff, CHANGELOG updated, README install steps tested on a clean clone, Discord permissions list in README unchanged or updated.

---

## 9. Architecture Decision Records

### ADR-0001: TypeScript on Node.js with the official MCP and discord.js SDKs

- **Context.** The server must speak MCP over stdio and talk to the Discord gateway and REST API. The project will be public and used by other people, so the stack must be widely known and well maintained.
- **Decision.** TypeScript (strict), Node.js, `@modelcontextprotocol/sdk` (`McpServer`), `discord.js` v14, `zod` for input schemas and config, `vitest` for tests. Minimum Node version: 20 (see OQ-2).
- **Trade-offs vs Python.**
  - The TypeScript MCP SDK is the reference implementation and is typically the first to receive protocol updates. The Python SDK (FastMCP) is also good but tracks it.
  - discord.js is the most widely used Discord library and has the most complete coverage of v14 features (threads, forum channels, pagination helpers). discord.py is maintained again since 2025 but has a smaller ecosystem around the options we need.
  - zod gives runtime validation plus JSON Schema conversion for MCP input schemas in one definition. Python would use pydantic, which is equally workable.
  - Python would ease scripting by non-JS users. The maintainer's stack is not stated as Python, so this is not a reason to switch.
- **Consequences.** Requires a Node build step (`tsc`) and `node_modules`. Type safety catches shape mismatches in the discord.js mapping layer. Contributors need Node familiarity.

### ADR-0002: stdio transport only, stdout reserved for protocol

- **Context.** Local MCP clients launch the server as a child process and speak JSON-RPC over stdin/stdout. Any stray byte on stdout corrupts the protocol.
- **Decision.** Use `StdioServerTransport` only. All logs go to stderr through `logging/logger.ts`. No `console.*` calls anywhere in `src/`. No HTTP or SSE transport in v0.1.
- **Consequences.** No network exposure of the MCP surface, which is good for security: only the local user's client can call tools. Remote use requires a future ADR. Debugging relies on stderr, which most clients surface in their logs.

### ADR-0003: Read-only surface for v0.1 with deny-by-default channel allowlist

- **Context.** Community bots with broad tool sets (the public `@taeraekim/discord-mcp` exposes about 37 tools, including channel and role deletion and bulk private messages) make it easy for a model to take destructive actions on a live server. The community owner needs analysis, not automation of writes.
- **Decision.** v0.1 exposes four read tools and one prompt. No write methods exist in `DiscordPort`. Channels must be on an explicit allowlist and the guild id must match. Any future write tool requires a new ADR, explicit confirmation in the tool input (e.g. a `confirm_token` produced by a dry-run), and a separate permission scope in the README.
- **Consequences.** Fewer tools means a smaller attack surface and less client confusion. Some requested features (auto-replying to unanswered questions) are deferred. The allowlist makes configuration slightly more work, and the server is single-guild by design.

### ADR-0004: Single Discord adapter, the only discord.js importer

- **Context.** discord.js types are large, mutable, and tied to a gateway client. If they leak into services or tools, the analysis cannot be tested without a live login and the library becomes hard to replace or upgrade.
- **Decision.** Only `src/discord/` imports `discord.js`. It implements `DiscordPort`, a narrow interface defined in `domain/ports.ts`, and maps raw objects to domain types in `mapping.ts`. Enforced by an ESLint `no-restricted-imports` rule and a CI grep.
- **Consequences.** One place to update when discord.js changes. Services are tested with a fake port. Slight extra code for mapping. Any discord.js feature not exposed by the port needs a port change first.

### ADR-0005: Pure analysis layer with injected time

- **Context.** Stats and unanswered-question detection depend on time windows. If they read the clock or do I/O, results are non-deterministic and hard to verify, and the reviewer cannot check correctness by reading the code alone.
- **Decision.** `src/domain/` contains only pure functions over plain data. `now` is a parameter. Paging and I/O happen in `services/` before domain functions are called. Domain functions do not throw for normal inputs; they return result objects.
- **Consequences.** Analysis can be tested exhaustively with small fixtures. The services layer does more orchestration. Pagination logic must be kept out of domain functions, which means stats computed on a truncated page must report that they were truncated.

### ADR-0006: Pull-based design, no gateway event handling in v0.1

- **Context.** Live message events would require a persistent process state, a store, and more privileged intents than needed. The use cases are questions over history ("what happened this week").
- **Decision.** Tools fetch history on demand. The client logs in to the gateway only to obtain the channel cache and an authenticated session; no event listeners are registered. Non-privileged intents only, plus `MessageContent`.
- **Consequences.** No state between calls, simpler reasoning. Stats may be slower on busy channels (bounded by the page budget). Real-time features are out of scope.

---

## 10. Rules for implementers

The reviewer checks each rule. A violation blocks merge.

1. `discord.js` is imported only from files under `src/discord/`. (Enforced by ESLint and a CI grep.)
2. `src/domain/` imports nothing from `discord.js`, `node:*` I/O modules, `process`, or `src/services|tools|discord|config|logging`. It reads no clock (`Date.now()`, `new Date()` without argument are forbidden there).
3. Domain functions are pure: same inputs, same outputs, no mutation of arguments, no randomness.
4. No `console.log`, `console.error`, `console.info`, or `process.stdout.write` in `src/`. Use the injected logger. Only `index.ts` may touch `process.stdin`/`process.stdout` (and only through the SDK transport).
5. Every tool is defined in `src/tools/` with a zod input schema and a non-empty `description` written for the model (what it returns, the limits, when to use it).
6. Every tool handler is wrapped by the registry, which validates input with `safeParse`. Handlers never trust raw `args`.
7. Every tool result goes through `ok` or `fail`. Handlers never throw to the SDK for expected failures.
8. Tool names are prefixed `discord_` and use snake_case. Names are stable once released.
9. The service layer checks the channel allowlist and guild id before calling the port. A new tool that touches a channel must go through this check.
10. `DiscordPort` exposes read methods only. No method name starts with `send`, `edit`, `delete`, `create`, `update`, `add`, `remove`, `ban`, `kick`, `set`, or `pin`.
11. The token is read only from `DISCORD_BOT_TOKEN`. It never appears in source, tests, fixtures, logs, errors, or tool output. Test fixtures use obviously fake values such as `test-token-not-real`.
12. Message content, author ids, and author names are never logged. Logs contain ids of channels and requests, counts, durations, and codes.
13. Every fetch loop has a page budget and a time budget. No unbounded `while (true)` over Discord pages.
14. Output is capped (items, excerpt length, total bytes) and truncation is reported in the payload.
15. No DM or group DM channel is ever fetched or listed. The adapter rejects them.
16. Time is passed into functions as an argument (`now`). Only `index.ts` or `server.ts` reads the real clock.
17. Errors carry an `ErrorCode`. Raw discord.js or REST error objects are not returned to the client.
18. Dependencies are added with an exact or caret version in `package.json` and a lockfile update in the same commit. New runtime dependencies need a one-line justification in the PR.
19. Every public behavior change updates the CHANGELOG `Unreleased` section.
20. Each PR includes unit tests for new domain and service logic. Adapter changes include mapping tests with raw-shaped fixtures.
21. No file in the repository contains a real token, guild id, or channel id from the maintainer's server. Examples use placeholders.
22. `README.md` lists exactly the Discord permissions and intents the code requests. A change to either updates the README in the same PR.

---

## 11. Open questions

### For the designer (technical)

- **OQ-1: Message Content intent and REST reads.** The `MessageContent` privileged intent is needed for the gateway. Confirm whether REST message fetches (`GET /channels/{id}/messages`) also return empty `content` without the intent, or whether the gateway toggle alone is enough. Also confirm the approval path and timeline for a server-count-based verification (100+ guilds). The design assumes the intent is required for v0.1 regardless.
- **OQ-2: Minimum Node version.** The brief says `>=18`. Node 18 is past end of life. Propose `engines: ">=20.19"` or `">=22"`, to be confirmed against the MCP SDK and discord.js versions chosen at implementation time.
- **OQ-3: MCP SDK input validation behavior.** Confirm how the installed SDK version handles schema validation failures (protocol error vs `isError` result). The design validates in our registry wrapper either way, but the observed client-facing behavior should be verified and documented.
- **OQ-4: Gateway login in v0.1.** Logging in with `Client` opens a gateway connection just to fill the cache. Alternative: use the `REST` class and the REST routes only, which avoids the gateway entirely. Decide after checking whether `channel.messages.fetch` and thread listing need the cache. Trade-off: `Client` offers typed channel objects; REST is lighter.
- **OQ-5: Threads and forums.** Support channels are often forum channels or threads. Decide whether `discord_find_unanswered_questions` must scan active and archived threads under an allowed forum, and whether archived threads need `ReadMessageHistory` only. Confirm the endpoints (active threads listing) and their pagination.
- **OQ-6: Question detection quality.** The heuristic (question mark, interrogative word, no reply) will have false positives such as "?" in code or jokes. Decide whether v0.1 ships the heuristic alone or also returns a `confidence` field. Language coverage: English and Spanish are proposed.
- **OQ-7: "Reply" detection.** Discord replies set `message_reference`. Many answers are plain messages without a reference. Decide the rule: is any later non-bot message in the same thread within N hours an answer, or only replies that reference the question? Affects false "unanswered" counts.
- **OQ-8: Author identity in output.** Unanswered-question results need to show who asked. Options: raw author id, display name, or a stable pseudonym (HMAC of the id with a per-process salt). Decide the default. Pseudonym is the privacy-preferring option.
- **OQ-9: Discord rate-limit budgets.** discord.js handles 429 and per-route buckets. Confirm that the default retry behavior is acceptable for a 20 s wall-clock budget, and whether the `rest` retry options should be set explicitly.
- **OQ-10: Structured output.** Whether to also emit `structuredContent` with an output schema for each tool. Clients vary in support; text JSON is the baseline.
- **OQ-11: Draft announcement as prompt.** Confirm that an MCP prompt is acceptable for drafting, rather than a tool. The prompt would take a list of facts and style notes and return instructions. No Discord access.

### For the user (product and operations)

- **UQ-1: Server size and verification.** Is the server one guild, and will it stay under 100 guilds? This decides whether the privileged intent approval is a real concern for a self-hosted, single-guild bot.
- **UQ-2: Which channels are support channels?** Provide the channel names and whether they are forums or text channels. Needed to set `DISCORD_ALLOWED_CHANNEL_IDS` and the question-detection defaults.
- **UQ-3: Are you comfortable sending message excerpts (up to 280 characters) to your MCP client's model?** If not, v0.1 needs a counts-only mode for recent messages and unanswered questions.
- **UQ-4: License.** MIT (simplest, common for community tools) or Apache-2.0 (explicit patent grant)? Assumed MIT until decided.
- **UQ-5: Language of user-facing output.** Tool descriptions and error messages are in English. Is Spanish output needed for the community's posts, or is that left to the model at drafting time?
- **UQ-6: Hosting and audience.** Confirm that v0.1 is for local use only (clone and run), and that the repository will be public from the first commit. This affects whether `SECURITY.md` and a disclosure process are needed on day one (assumed yes).
- **UQ-7: Future writes.** Is there a specific write action you expect to add later (for example, posting a drafted announcement)? If yes, it will get its own ADR with confirmation rules, and it may change the permission set you grant the bot.
