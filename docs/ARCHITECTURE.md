# mcp-discord-connect: Architecture

Status: draft v0.1, revision 3 (revision 2 plus review fixes: forum eligibility, proposal and commit concurrency, error text sanitization, ADR-0008). Revision 2 applied designer amendments A1 to A7 and owner decisions. Owner: community maintainer. Language of code and docs: English.

This document is the contract the implementation must follow. Where it says MUST, the code reviewer checks it. Open questions are collected in section 11. Changes from revision 1 are listed in section 12.

---

## 1. Scope and non-goals (v0.1)

### In scope

A local MCP server, launched by an MCP client (Claude Code, Claude Desktop, or any stdio-capable client), that lets the community owner **read** their Discord server and manage **which channels may be read** through a local allowlist:

- `discord_list_channels`: list the allowlisted channels (name, id, type, parent category).
- `discord_get_recent_messages`: return a bounded page of recent messages from one allowlisted channel.
- `discord_channel_activity_stats`: message counts over a time window (totals, per day, distinct authors, top authors by message count). Requires paginated history fetch.
- `discord_find_unanswered_questions`: scan one or more allowlisted channels and return messages that look like questions and have no reply in the window.
- `discord_discover_channels`: scan the configured guild and list the text-based channels the bot can view, marking which are already allowlisted. Read-only against Discord (ADR-0007).
- `discord_propose_allowlist_change` and `discord_confirm_allowlist_change`: add or remove an allowlist entry in two steps, with verification (ADR-0007). The change is a local file write, not a Discord write.
- Drafting of announcements is **not a tool**. It is an MCP prompt (`draft_announcement`) that takes facts and returns instructions. The model writes the text; the server writes nothing to Discord.

### Non-goals (v0.1)

- **No writes to Discord.** No send, edit, delete, pin, react, role, permission, channel, or member changes. No webhooks. The only writes the server makes are to its local allowlist file (ADR-0007).
- **No DM or group DM access.** Ever. Direct-message channels are rejected by the adapter.
- **No moderation tools**, no member lists or member PII beyond what message authors already expose, no presence or voice data.
- **No gateway event streaming.** The server does not react to live events; every tool call is a pull.
- **No persistence beyond the allowlist file.** No database, no message cache on disk, no analytics history. Each read call is stateless. Pending allowlist proposals live in memory only (section 5).
- **No multi-guild support.** One guild per server process (see ADR-0003 consequences). Multi-guild is a v0.2 question.
- **No NSFW channels.** Refused for allowlisting and for reads (rule 27).
- **No threads as allowlist entries.** Threads are read only under an allowlisted parent (OQ-13).
- **No hosting.** Runs locally over stdio only. No HTTP/SSE transport.
- **No npm publication in v0.1.** Distributed as a git repository, installed by cloning and building.
- **No bundled copy of or derivation from `@taeraekim/discord-mcp`.** We only use its public tool list as a negative reference for scope.

### Roadmap (not in v0.1 scope)

- **`review_channel` prompt (A5, deferred to v0.2).** A second prompt that fixes the workflow list, measure, find open questions, sample posts, recommend. Deferred by owner decision to keep the v0.1 prompt surface to one prompt. When added, it needs a one-line ADR-0003 update.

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
|   depends on DiscordPort and AllowlistStore interfaces only   |
+-------------------------------+-------------------------------+
| Domain / analysis (pure)      | Discord adapter (ONLY        |
| (src/domain/)                 | discord.js importer)         |
|   types, stats, question      | (src/discord/)               |
|   detection, output shaping,  |   implements DiscordPort     |
|   allowlist verification      |   maps raw -> domain types   |
|   NO I/O, NO discord imports  |                              |
+-------------------------------+------------------------------+
| Local store (src/store/)      | Cross-cutting: config        |
|   allowlist file, atomic      | (src/config/), logging       |
|   writer; implements          | (src/logging/), errors       |
|   AllowlistStore              | (src/errors.ts)              |
+-------------------------------+------------------------------+
```

Dependency direction (arrows mean "may import"):

- `tools` -> `services`, `config`, `logging`, `errors`, `domain` (types only for schemas)
- `services` -> `domain`, `errors`, `logging`, and the `DiscordPort` and `AllowlistStore` **types** from `domain/ports.ts`
- `discord` -> `domain` (types), `errors`, `logging`, `config`, and `discord.js`
- `store` -> `domain` (types and the `AllowlistStore` port), `config` (file path), `errors`, `logging`, and `node:fs`
- `domain` -> nothing outside `domain` (and the standard library, if needed)
- `server.ts` / `index.ts` are the only composition root: they wire the concrete adapter and store into services.

Forbidden edges are listed as rules in section 10.

### Responsibilities by layer

| Layer | Responsibility | Must not |
|---|---|---|
| Transport/bootstrap | Read config, build the logger, create the adapter and store, create `McpServer`, register tools, connect stdio, handle SIGINT/SIGTERM and logout the Discord client | Contain business logic; write to stdout |
| Tool registry | Describe each tool (name, description, zod input schema), validate input, call the service, shape the result or error | Call discord.js, the adapter, or the store directly |
| Services | Implement each use case over `DiscordPort`, `AllowlistStore`, and domain functions; enforce page and time budgets; hold pending proposals in memory | Know about MCP or discord.js; touch the filesystem |
| Domain | Pure transformations on normalized data, including allowlist verification over a channel snapshot | Perform I/O, read the clock (time is passed in), read env |
| Discord adapter | Implement `DiscordPort` with discord.js v14; check channel type, guild, NSFW, and permissions; map raw objects to domain types; translate Discord API errors to `AppError` | Leak discord.js types outside `src/discord/`; perform any write |
| Local store | Read and atomically write the allowlist file; validate its schema | Write any file other than the allowlist file; overwrite a file it could not parse |
| Config | Parse and validate environment variables with zod; resolve the allowlist file path; expose an immutable `Config` | Log values of secrets |
| Logging | Structured logger writing to stderr; redaction | Write to stdout |
| Errors | Error classes with stable codes; sanitization helper | Carry the token or raw message content |

---

## 3. Directory layout

```
mcp-discord-connect/
├─ package.json              name, bin, engines (node >=24), scripts
├─ tsconfig.json             strict, NodeNext module resolution, outDir dist/
├─ vitest.config.ts
├─ eslint.config.js          lint rules that enforce section 10 (no-console, import restrictions)
├─ .env.example              variable names with empty values, never a real token
├─ .gitignore                .env, .env.*, !.env.example, dist/, node_modules/, allowlist*.json, *.tmp, .allowlist*.tmp
├─ README.md                 install, Discord app setup, client configuration, allowlist management
├─ CHANGELOG.md              Keep a Changelog format
├─ SECURITY.md               how to report vulnerabilities, token handling
├─ LICENSE
├─ .github/
│  ├─ workflows/ci.yml       install, lint, typecheck, test, build on push and PR
│  └─ dependabot.yml
├─ docs/
│  ├─ ARCHITECTURE.md        this file
│  └─ TOOL_DESIGN.md         tool and UX contract
├─ src/
│  ├─ index.ts               entry point (#!/usr/bin/env node). Loads config, starts server. Only file touching process.stdin/stdout
│  ├─ server.ts              createServer(deps): builds the low-level SDK Server (ADR-0008), registers tools and prompts
│  ├─ errors.ts              AppError, error codes, sanitizeError(err, secrets)
│  ├─ config/
│  │  ├─ config.ts           zod schema for env; loadConfig(env): Config
│  │  └─ paths.ts            resolveAllowlistPath(env, platform, homedir): absolute path
│  ├─ logging/
│  │  └─ logger.ts           createLogger({level, sink, redactor}); writes JSON lines to stderr
│  ├─ store/
│  │  └─ allowlist-file.ts   createAllowlistFileStore(path): AllowlistStore; atomic write (temp file + rename)
│  ├─ tools/
│  │  ├─ registry.ts         ToolDefinition type; registerTools(server, defs, ctx)
│  │  ├─ result.ts           ok(data) / fail(err) -> MCP CallToolResult
│  │  ├─ list-channels.ts    definition for discord_list_channels
│  │  ├─ recent-messages.ts  definition for discord_get_recent_messages
│  │  ├─ activity-stats.ts   definition for discord_channel_activity_stats
│  │  ├─ unanswered.ts       definition for discord_find_unanswered_questions
│  │  ├─ discover-channels.ts          definition for discord_discover_channels
│  │  ├─ propose-allowlist-change.ts   definition for discord_propose_allowlist_change
│  │  └─ confirm-allowlist-change.ts   definition for discord_confirm_allowlist_change
│  ├─ prompts/
│  │  └─ draft-announcement.ts  MCP prompt template (no Discord access)
│  ├─ services/
│  │  ├─ channels.ts         listAllowedChannels, resolveChannelRef(port, allowlist, ref)
│  │  ├─ history.ts          fetchWindow(port, channelId, window, budget): paginated fetch
│  │  ├─ activity.ts         channelActivityStats(...)  = fetchWindow + domain stats
│  │  ├─ questions.ts        findUnansweredQuestions(...) = fetchWindow + domain detection
│  │  └─ allowlist.ts        discoverChannels, proposeChange, confirmChange; in-memory proposal store
│  ├─ domain/                PURE. No imports from discord.js, node:fs, node:net, process, Date.now()
│  │  ├─ types.ts           Message, ChannelRef, ChannelSnapshot, GuildSnapshot, Allowlist, TimeWindow, ...
│  │  ├─ ports.ts           DiscordPort and AllowlistStore interfaces (the only I/O contracts)
│  │  ├─ window.ts          window math, bucket keys (takes `now` as argument)
│  │  ├─ stats.ts           computeActivityStats(messages, window, opts)
│  │  ├─ questions.ts       isLikelyQuestion(msg), detectUnanswered(messages, opts)
│  │  ├─ allowlist.ts       verifyAddition(snapshot, allowlist, candidateId, cap), applyChange(allowlist, change)
│  │  └─ output.ts          capMessages / capBytes / excerpt(content, maxChars); rewriteMentions(text, names)
│  └─ discord/              THE ONLY directory allowed to import discord.js
│     ├─ client.ts          createDiscordClient(token): discord.js Client, login, destroy
│     ├─ adapter.ts         createDiscordPort(client, cfg): implements DiscordPort (read methods only)
│     ├─ mapping.ts         raw discord.js Message/Channel -> domain types (pure function of raw shape)
│     └─ errors.ts          map discord.js/REST errors (codes 10003, 50001, 50013, 429) -> AppError
└─ tests/
   ├─ unit/
   │  ├─ domain/             stats, questions, window, output, allowlist verifier (no mocks needed)
   │  ├─ services/           use cases against fakes (FakeDiscordPort, FakeAllowlistStore, fake clock)
   │  ├─ store/              atomic writer, corrupt-file refusal, schema validation (temp dir)
   │  ├─ tools/              schema validation and result mapping
   │  ├─ config/             env parsing, path resolution per platform
   │  └─ logging/            redaction
   ├─ fakes/
   │  ├─ fake-discord-port.ts     in-memory DiscordPort with scripted pages, snapshots and errors
   │  ├─ fake-allowlist-store.ts  in-memory AllowlistStore
   │  ├─ fixtures.ts              message and snapshot factories; placeholder ids only
   └─ integration/           optional; needs a real test guild; excluded from CI by default
```

Notes:
- `prompts/` is a small addition beyond the requested layers. It is an MCP prompt, not a tool, so it does not add to the tool surface.
- `services/` is the use-case layer. It keeps the tool handlers thin and makes use cases testable with fakes.
- `store/` exists so that file I/O is outside `domain/` and `services/`, and so the atomic-write rules have one owner.

---

## 4. Data flow: one tool call, end to end

Example: `discord_find_unanswered_questions({ channels: ["100000000000000001"], window_hours: 72, min_age_minutes: 60 })`.

1. **Transport.** The MCP client writes a JSON-RPC `tools/call` message to the server's stdin. The SDK's stdio transport parses it. Nothing is written to stdout except JSON-RPC responses.
2. **Registry, validation.** `registerTools` wraps every handler. The wrapper calls `schema.safeParse(args)` with the tool's zod schema. On failure it returns `fail(new AppError("INVALID_INPUT", ...))` as an `isError` result. This is done by us, not left to the SDK, so the behavior does not depend on SDK version.
3. **Registry, policy.** The wrapper creates a request context: `{ requestId, toolName, logger: child({ requestId, tool }) }`. The service loads the current allowlist from `AllowlistStore` and checks every channel against it, so the check cannot be skipped by a new tool.
4. **Service.** `findUnansweredQuestions(port, allowlist, cfg, input, now)` resolves each channel reference (section 7.1), computes the window from `now` (passed in), and calls `fetchWindow` for each channel.
5. **Services, paging.** `fetchWindow` calls `port.fetchMessages(channelId, { before, limit: 100 })` in a loop. It stops when (a) it reaches messages older than the window start, (b) the page budget is exhausted (default 10 pages = 1,000 messages), or (c) the wall-clock budget (default 20 s) expires. If it stopped early it sets `truncated: true` with a reason.
6. **Adapter.** `createDiscordPort` calls `channel.messages.fetch({ limit, before })` through discord.js. Before fetching it verifies `channel.guildId === cfg.guildId`, that the channel is not NSFW, and that the channel type is a text, announcement, forum-post, or thread type under an allowlisted parent. Anything else throws `AppError("CHANNEL_NOT_ALLOWED")`. `mapping.ts` converts each discord.js `Message` into a domain `Message`: id, channelId, authorId, authorIsBot, createdAt (ISO string), content, referencedMessageId, threadId. Attachments, embeds, reactions, and member objects are dropped.
7. **Domain.** `detectUnanswered(messages, { minAgeMs, now })` is pure. It finds messages that match `isLikelyQuestion` (question mark, or interrogative opening word in English and Spanish), are older than `min_age_minutes`, and have no later message in the same channel or thread that references them or comes from a different human author within 48 hours. Returns a plain array.
8. **Output shaping.** `output.ts` rewrites raw mentions (A4), replaces author ids with per-call labels (A3), caps the result at 50 items, cuts each `content` excerpt at 280 characters, and caps the total serialized size at 32 KB. Truncation is reported in the payload, never silent.
9. **Result.** `ok(payload)` returns `{ content: [{ type: "text", text: JSON.stringify(payload) }] }`. Structured output is not used in v0.1 (OQ-10).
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

- **Deny by default.** A channel is readable only if it is on the allowlist. An empty allowlist is valid at startup; every read then returns `CHANNEL_NOT_ALLOWED` until the owner adds channels (ADR-0007).
- **Allowlist source.** The allowlist file is the source of truth (see "Allowlist file, path, and seed" below). The environment variable is an optional seed only.
- `DISCORD_GUILD_ID` is required. The adapter rejects any channel whose `guildId` differs. This prevents accidental reads from another server the bot was invited to. The allowlist file records the guild id; a file for another guild makes startup fail with `CONFIG_INVALID`.
- **No DMs.** The adapter checks `channel.isDMBased()` and `channel.guildId` and refuses non-guild channels. There is no code path that calls `users.createDM` or fetches DM channels.
- Threads are allowed only when their parent channel is on the allowlist.
- **No NSFW.** Refused when allowlisting (rule 27) and refused at read time by the adapter.

#### Allowlist file, path, and seed (ADR-0007)

- **Path.** `DISCORD_ALLOWLIST_PATH` if set (must be absolute; otherwise `CONFIG_INVALID`). Otherwise per OS:
  - Windows: `%APPDATA%\mcp-discord-connect\allowlist.json`
  - macOS: `~/Library/Application Support/mcp-discord-connect/allowlist.json`
  - Linux: `$XDG_CONFIG_HOME/mcp-discord-connect/allowlist.json`, or `~/.config/mcp-discord-connect/allowlist.json` if `XDG_CONFIG_HOME` is unset.
- **Format.** `{"version": 1, "guild_id": "...", "channels": [{"id", "name", "type", "visibility", "source": "env_seed" | "proposal", "added_at"}]}`. The file is local owner data; it is never committed (section 5.4).
- **Precedence.** If the file exists, it wins. `DISCORD_ALLOWED_CHANNEL_IDS` is then ignored, and a stderr warning is logged if the variable is set and differs from the file.
- **Seed.** If the file does not exist and `DISCORD_ALLOWED_CHANNEL_IDS` is set, the server creates the file from the variable's ids (`source: "env_seed"`, not verified against Discord at seed time). If neither exists, the allowlist is empty.
- **Cap.** The variable and the file both hold at most 50 channels (A7). Above 50 is `CONFIG_INVALID`.
- **Corrupt file.** A file that fails to parse or validate makes startup fail with `CONFIG_INVALID`. The server never overwrites it.
- **Concurrency (rev 3).** Within one server process, commits are serialized by a promise-chain lock in the store. Inside the lock the store re-reads the file and compares its revision with the one the proposal was built on; a mismatch is `PROPOSAL_INVALID`. Two confirms built on the same revision therefore yield one success and one `PROPOSAL_INVALID`. **Cross-process races are not handled in v0.1.** The design assumes a single server process per owner and allowlist file. Two processes writing the same file can still lose an update.
- **Full-file validation (rev 3).** Before writing, the store validates the whole serialized file against the file schema (including the 50-entry cap). Invalid content fails with `ALLOWLIST_WRITE_FAILED` and the file is not touched.

### Discord permissions (least privilege)

Required for v0.1, and nothing else:

| Permission | Why | Notes |
|---|---|---|
| View Channels (`ViewChannel`) | See allowed channels; discovery; eligibility check | Required |
| Read Message History (`ReadMessageHistory`) | Fetch past messages | Required |
| Message Content intent (gateway, privileged) | Message `content` is empty without it for most messages | Needs Developer Portal toggle; approval needed above 100 servers (see OQ-1) |

Explicitly **not** requested: Send Messages, Manage Messages, Manage Channels, Manage Roles, Administrator, Manage Threads, Server Members intent, Presence intent, any voice permission.

Gateway intents used by `new Client(...)`: `Guilds` and `GuildMessages` (non-privileged) and `MessageContent` (privileged). No event listeners are registered in v0.1 (pull model). `GuildMembers` and `GuildPresences` are not requested. The `@everyone` permission read used for visibility classification comes from the guild role cache, which `Guilds` provides.

### Read-only guarantee against Discord

- No tool calls a Discord write endpoint. The `DiscordPort` interface exposes only read methods, so a write is not expressible in the service layer.
- A test asserts that `DiscordPort`'s method names all start with `list`, `fetch`, or `get`.
- A lint rule forbids importing `discord.js` write methods by name in the services layer (sending, editing, deleting). See section 10.
- **Local allowlist writes are not Discord writes (ADR-0007).** Adding or removing an allowlist entry changes only the local allowlist file. It never calls Discord to change anything. The v0.1 rule "no writes to Discord" still holds in full.

### Runtime allowlist management (ADR-0007)

- **Discovery** (`discord_discover_channels`). Lists text, announcement and forum channels in the configured guild that the bot can view, with `allowed`, `visibility`, `category`, `type`, `eligible`, and `reason`. Forum channels are listed with `eligible: false` and the reason "forum channels are not supported in v0.1" (rev 3, see OQ-5). NSFW channels are omitted. Read-only. Cap: 200 entries.
- **Proposal** (`discord_propose_allowlist_change`, `action: "add"`). Runs the verification below against a fresh guild snapshot. If every check passes, returns a verification report and a `proposal_id`. The proposal is held in memory, is single use, expires after 10 minutes, and is bound to one action and one channel id. Add accepts a channel **id** only; names come from discovery output.
- **Proposal** (`action: "remove"`). Removes an allowlist entry by id, or by name matched against the allowlist (A2). Needs no Discord read. Also two-step.
- **Confirmation** (`discord_confirm_allowlist_change`). Takes `proposal_id` and `acknowledge_restricted`. It re-runs verification on a fresh snapshot (the world may have changed), refuses restricted channels without acknowledgement, then commits through the atomic writer. It returns the new count.

**Verification checks for an add** (pure, in `domain/allowlist.ts`, over a `GuildSnapshot`). All checks are evaluated and reported. The error code comes from the first failing check in this order:

| # | Check | Failure code |
|---|---|---|
| 1 | Candidate id is 17 to 20 digits | `INVALID_INPUT` |
| 2 | Channel exists in the configured guild (`guildId` match) | `CHANNEL_NOT_FOUND` |
| 3 | Type is `text` or `announcement`. Not forum (rev 3: forum channels are not supported in v0.1, OQ-5), voice, stage, category, thread, or DM | `CHANNEL_NOT_ELIGIBLE` |
| 4 | Not NSFW | `CHANNEL_NOT_ELIGIBLE` |
| 5 | Bot has `ViewChannel` and `ReadMessageHistory` on it | `CHANNEL_NOT_ELIGIBLE` |
| 6 | Id is not already allowlisted | `CHANNEL_DUPLICATE` |
| 7 | Normalized name (lowercase, trimmed, no leading `#`) does not equal the name of an allowlisted channel in the current snapshot | `CHANNEL_NAME_COLLISION` |
| 8 | Allowlist has fewer than 50 entries | `ALLOWLIST_FULL` |
| 9 | Visibility: `public` if `@everyone` has `ViewChannel` on the channel, otherwise `restricted` | Not a failure; sets `requires_acknowledgement` for restricted |

Check 7 refuses same-name channels in different categories even though Discord allows them, because name resolution (section 7.1) would become ambiguous. This is a deliberate choice (UQ-9).

### Output and resource limits

- Max messages per call: 100 returned to the client (the page size is 100 for fetches, but results are capped).
- Max excerpt length per message: 280 characters.
- Max serialized payload: 32 KB. Max pages per call: 10. Max wall-clock per call: 20 s.
- Max concurrent Discord requests per process: 1 per channel, with discord.js handling per-route buckets.
- Max allowlist entries: 50. Max pending proposals: 20 (oldest evicted).

### Privacy of user content

- Message content is returned to the MCP client only when a tool needs it (recent messages, unanswered questions). Activity stats return counts only.
- Author ids and names never appear in output. Members are labeled per call (`user_1`, `bot_1`) (A3, OQ-8 closed). Labels cannot be linked across calls, and the README says so.
- Raw mentions (`<@id>`, `<@&id>`, `<#id>`) are rewritten before excerpts are cut (A4).
- Discovery shows the names of non-allowlisted channels to the model. This is the one place non-allowlisted names are returned, and it is the owner's explicit choice to call it. The README states it.
- Logs never contain message content, author ids, author names, channel names, file paths, or the token.
- The README states that tool output is sent to whichever model the MCP client uses, and that server admins should only allowlist channels they are comfortable sharing with that model.

### Allowlist changes and client approval

- The confirm step is a tool, so a model can call it. The server cannot tell the owner's approval from the model's own decision. The protection is the two-step design: a proposal cannot commit by itself, the proposal is single use and expires, and the report must be shown to the owner first (the tool description and the `next` field of the proposal say so). The README tells the owner to keep client tool approval enabled for `discord_confirm_allowlist_change` (UQ-8).

### Public repository hygiene (repository planned to be PUBLIC)

The following MUST NOT be committed, in any file, branch, or fixture:

- The local allowlist file (any name matching `allowlist*.json`) and any copy of it.
- Bot tokens, client secrets, `Bot ` headers, or any string in the token shape. Use `test-token-not-real` in tests.
- `.env`, `.env.*` (except `.env.example`), and `.env.test`.
- Real channel ids, guild ids, role ids, or member ids from the owner's server, in docs, examples, tests, or fixtures. Use placeholders such as `100000000000000001` and fixture factories in `tests/fakes/fixtures.ts`.

Controls: `.gitignore` lists the entries above; GitHub secret scanning and push protection are enabled (section 5, Supply chain); the pre-release checklist (section 8) includes a secrets scan of the diff. If a secret or real id is committed, the token is rotated and history is rewritten before the repository is made public.

### Supply chain

- Dependencies pinned via lockfile. Dependabot enabled. CI runs `npm audit --omit=dev` (fail on high). CodeQL on push. Secret scanning and push protection enabled on the GitHub repository.

---

## 6. Error model

### Internal error type

```ts
// src/errors.ts (shape, not final code)
type ErrorCode =
  | "INVALID_INPUT"            // zod validation failed
  | "CONFIG_INVALID"           // startup only; never reaches a tool call
  | "CHANNEL_NOT_ALLOWED"      // not in allowlist, DM, NSFW, or other guild
  | "CHANNEL_AMBIGUOUS"        // name matches 2 or more allowlisted channels (A2)
  | "CHANNEL_NOT_FOUND"        // Discord 10003, or add candidate not in the configured guild
  | "CHANNEL_NOT_ELIGIBLE"     // add: wrong type, NSFW, or bot lacks ViewChannel/ReadMessageHistory
  | "CHANNEL_DUPLICATE"        // add: id already allowlisted
  | "CHANNEL_NAME_COLLISION"   // add: name equals an allowlisted channel's name
  | "ALLOWLIST_FULL"           // add: 50-entry cap reached
  | "CONFIRMATION_REQUIRED"    // confirm: restricted channel without acknowledge_restricted
  | "PROPOSAL_INVALID"         // confirm: unknown, expired, used, or stale proposal
  | "ALLOWLIST_WRITE_FAILED"   // local write failed; the previous file is intact
  | "ACCESS_DENIED"            // Discord 50001 Missing Access
  | "PERMISSION_DENIED"        // Discord 50013 Missing Permissions
  | "RATE_LIMITED"             // 429 after discord.js retries exhausted
  | "DISCORD_UNAVAILABLE"      // 5xx or network failure
  | "INTERNAL";                // bug; message is generic
```

`BUDGET_EXCEEDED` is not an error code (A1). Budget exhaustion is represented only as `truncation.reason` (`page_budget`, `time_budget`) on a successful result.

`AppError` carries `code`, a human-readable `message` safe for the client, and an optional `cause` that is never serialized.

### Mapping to MCP tool results

- Every tool handler result goes through `ok` or `fail` in `tools/result.ts`.
- `fail(err)` returns `{ isError: true, content: [{ type: "text", text: "<CODE>: <safe message>" }] }`. Every `text` passes through `sanitizeText` first, including input validation messages and prompt errors (rev 3).
- Errors are **tool results**, not JSON-RPC protocol errors. Protocol errors are reserved for unknown tool names and malformed JSON-RPC, which the SDK handles.
- Budget exhaustion is **not** an error: the call returns partial data with `truncated: true` and a `truncation` object.
- A failed allowlist verification is an error result with the code from the verification table (section 5). A passing verification is a success result with the report.

### Sanitization

`sanitizeError(err, secrets)`:
1. Takes `err.message` or the `AppError.message`, never a stack trace or `cause` in the client-facing text.
2. Replaces every occurrence of the token and any token-shaped string with `[REDACTED]`.
3. Replaces local file paths with `[LOCAL_PATH]` (the allowlist path is never shown to the model).
4. For `INTERNAL`, returns the fixed text "Internal error. See server stderr for request id <id>." The stack goes to stderr only.
5. Discord REST errors: the `code` and `message` fields are mapped to our codes; the raw request object (which contains headers including `Authorization`) is never forwarded.
6. Input validation messages never echo parameter names or values. An unknown parameter is reported as a count ("unknown parameter not allowed."); an invalid enum value is reported without the value (rev 3).
7. For `INTERNAL`, the operator sees the cause's name and message in stderr, passed through `sanitizeText` before the outcome line. The client still gets the generic text (rev 3).

### Process-level

- `unhandledRejection` and `uncaughtException` are caught in `index.ts`, logged via the redacted logger, and the process exits with code 1. A tool error never kills the process; only startup or a true crash does.
- A crash during an allowlist write leaves either the old or the new file, never a partial one (rule 25).
- On SIGINT/SIGTERM: stop accepting calls, discard pending proposals, `client.destroy()`, exit 0.

---

## 7. Testability

| Layer | Test type | Dependencies | Notes |
|---|---|---|---|
| `domain/` | Unit, pure | None | Property-style tests for window math and question detection; time always injected |
| `domain/allowlist.ts` | Unit, pure | `GuildSnapshot` fixtures | Table-driven: one case per check in section 5, plus ordering of the failure code, cap boundary (49, 50), and mention and label rewriting |
| `services/` | Unit | `FakeDiscordPort`, `FakeAllowlistStore`, fake clock | Paging, budgets, allowlist enforcement, truncation flags; proposal expiry (10 min), single use, confirm re-verification |
| `store/` | Unit | Temp directory | Atomic write (rename), crash simulation leaves old file intact, corrupt file refused and not overwritten, schema validation |
| `tools/` | Unit | Services stubbed or faked | Zod validation, `ok`/`fail` mapping, no token or local path in error text |
| `config/` | Unit | Plain objects as env; injected platform and homedir | Missing, empty, malformed values; path resolution per OS; seed and precedence rules |
| `logging/` | Unit | In-memory sink | Redaction of token and token-shaped strings; no stdout writes |
| `discord/` | Unit with **fake discord.js client** | Hand-built objects matching the used subset of the discord.js shape | Mapping, snapshot fields (permissions, `@everyone` visibility), channel checks, error translation table |
| `discord/` | Integration (optional) | Real test guild and bot | Run locally with a `.env.test`, never in default CI |
| `index.ts` / `server.ts` | Smoke | In-process `Client` from `@modelcontextprotocol/sdk` with linked in-memory transport | Lists tools, calls one read tool and one proposal against the fakes |

### FakeDiscordPort

`DiscordPort` is a small interface in `domain/ports.ts`:

```ts
interface DiscordPort {
  listChannels(guildId: string): Promise<ChannelSnapshot[]>;   // text, announcement, forum, voice, stage, category, thread, with permission facts
  fetchMessages(channelId: string, opts: { before?: string; limit: number }): Promise<Message[]>;
}

interface AllowlistStore {
  load(): Promise<Allowlist>;                                  // empty allowlist if the file does not exist
  commit(next: Allowlist, expectedRevision: string): Promise<void>; // atomic; fails if the file changed since expectedRevision
}
```

`ChannelSnapshot` carries: `id`, `guildId`, `name`, `type`, `parentName`, `nsfw`, `botCanView`, `botCanReadHistory`, `everyoneCanView`. The adapter fills the permission fields from discord.js permission checks on the bot member and on the `@everyone` role; the verifier never touches discord.js.

The fake is a class with a script: `pages: Record<channelId, Message[][]>`, `snapshots: ChannelSnapshot[]`, and `errors: Record<channelId, AppError>`. It records calls so tests can assert on page counts. No network, no timers.

### discord.js fakes

The adapter is tested by passing a stub object with only the methods it uses (`channels.fetch`, `messages.fetch`, `guildId`, `isDMBased()`, `type`, `nsfw`, `permissionsFor`). Tests must not import `discord.js` classes to build objects; they build plain objects shaped like the raw payload. This keeps tests fast and avoids a live login.

### Coverage gate

- Domain and services: 90% line coverage in CI.
- Overall: no gate in v0.1, to avoid gaming. Revisit at v0.2.

---

## 8. Versioning and release plan

- **Semver.** Starts at `0.1.0`. While `0.x`, a minor bump may include breaking changes to tool names or schemas; this is documented in the CHANGELOG. `1.0.0` is cut when tool names and output shapes are considered stable.
- **Tool names are API.** Renaming a tool or removing a field from its output is a breaking change.
- **CHANGELOG.md** in Keep a Changelog format, with an `Unreleased` section updated in each PR. Sections: Added, Changed, Deprecated, Removed, Fixed, Security.
- **Git tags** `vX.Y.Z` on `main`. A GitHub Release is created from the tag with the changelog section as notes.
- **CI on push and PR** (`.github/workflows/ci.yml`): Node matrix (Node 24, the minimum supported and current Active LTS), `npm ci`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm audit --omit=dev`. Integration tests are not run.
- **npm publication: not in v0.1.** Planned for a later release, with `npm publish --provenance` from a tagged workflow, a `files` allowlist in `package.json`, and a smoke test of `npx` in CI. Until then, install by cloning and running `npm run build`.
- **Pre-release checklist** (manual): secrets and real-id scan of the diff (section 5, repository hygiene), CHANGELOG updated, README install steps tested on a clean clone, README permissions list and allowlist section unchanged or updated.

---

## 9. Architecture Decision Records

### ADR-0001: TypeScript on Node.js with the official MCP and discord.js SDKs

- **Context.** The server must speak MCP over stdio and talk to the Discord gateway and REST API. The project will be public and used by other people, so the stack must be widely known and well maintained.
- **Decision.** TypeScript (strict), Node.js, `@modelcontextprotocol/sdk` (`McpServer`), `discord.js` v14, `zod` for input schemas and config, `vitest` for tests. Minimum Node version: 24 (LTS, supported until April 2028). Node 20 reached end of life on 30 April 2026; see OQ-2 and OQ-12.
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

### ADR-0003: Read-only surface for Discord, deny-by-default channel allowlist

- **Context.** Community bots with broad tool sets (the public `@taeraekim/discord-mcp` exposes about 37 tools, including channel and role deletion and bulk private messages) make it easy for a model to take destructive actions on a live server. The community owner needs analysis, not automation of writes.
- **Decision.** The server never writes to Discord. No write methods exist in `DiscordPort`. Channels must be on an explicit allowlist and the guild id must match. The surface is four read tools, three discovery and allowlist-management tools (ADR-0007), and one prompt. Any future Discord write tool requires a new ADR, explicit confirmation in the tool input (e.g. a `confirm_token` produced by a dry-run), and a separate permission scope in the README.
- **Consequences.** Fewer tools than the alternatives means a smaller attack surface and less client confusion. Some requested features (auto-replying to unanswered questions) are deferred. The allowlist is now managed at runtime (ADR-0007), but it is still per-guild and single-guild by design.

### ADR-0004: Single Discord adapter, the only discord.js importer

- **Context.** discord.js types are large, mutable, and tied to a gateway client. If they leak into services or tools, the analysis cannot be tested without a live login and the library becomes hard to replace or upgrade.
- **Decision.** Only `src/discord/` imports `discord.js`. It implements `DiscordPort`, a narrow interface defined in `domain/ports.ts`, and maps raw objects to domain types in `mapping.ts`. Enforced by an ESLint `no-restricted-imports` rule and a CI grep.
- **Consequences.** One place to update when discord.js changes. Services are tested with a fake port. Slight extra code for mapping. Any discord.js feature not exposed by the port needs a port change first.

### ADR-0005: Pure analysis layer with injected time

- **Context.** Stats, unanswered-question detection, and allowlist verification depend on time windows and on the state of the guild. If they read the clock or do I/O, results are non-deterministic and hard to verify, and the reviewer cannot check correctness by reading the code alone.
- **Decision.** `src/domain/` contains only pure functions over plain data. `now` is a parameter. Paging, I/O, and snapshot collection happen in `services/`, `store/`, and `discord/` before domain functions are called. Domain functions do not throw for normal inputs; they return result objects.
- **Consequences.** Analysis and allowlist verification can be tested exhaustively with small fixtures. The services layer does more orchestration. Pagination logic must be kept out of domain functions, which means stats computed on a truncated page must report that they were truncated.

### ADR-0006: Pull-based design, no gateway event handling in v0.1

- **Context.** Live message events would require a persistent process state, a store, and more privileged intents than needed. The use cases are questions over history ("what happened this week").
- **Decision.** Tools fetch history on demand. The client logs in to the gateway only to obtain the channel cache and an authenticated session; no event listeners are registered. Non-privileged intents only, plus `MessageContent`.
- **Consequences.** No state between read calls, simpler reasoning. Stats may be slower on busy channels (bounded by the page budget). Real-time features are out of scope.

### ADR-0007: Runtime allowlist in a local file, verified, two-step, not a Discord write

- **Context.** Requiring the owner to edit an environment variable and restart the client for every channel change is slow, and it makes discovery impossible. The owner needs to see which text channels exist, mark what is allowed, and add channels safely from inside the client. A channel allowlist change can expose a new channel to the model, so it must be deliberate.
- **Decision.**
  1. The allowlist is a local JSON file (section 5, "Allowlist file, path, and seed"). Writes are atomic: write a temp file in the same directory, flush it, then rename it over the target. A failed write leaves the previous file intact.
  2. Discovery is read-only against Discord.
  3. Add is two-step. `propose` runs verification on a fresh guild snapshot and returns a report and a single-use `proposal_id` (10-minute expiry, in memory). `confirm` re-runs verification on a fresh snapshot, requires `acknowledge_restricted` for restricted channels, re-reads the file to detect concurrent changes, and then commits.
  4. Verification is pure over a `GuildSnapshot` (table in section 5): exists in guild, type text/announcement (forum refused in rev 3), not NSFW, bot can view and read history, not a duplicate, no name collision, under the 50 cap, and visibility classification.
  5. Remove is two-step as well and needs no Discord read.
  6. `DISCORD_ALLOWED_CHANNEL_IDS` is a seed only; the file wins when it exists.
- **Why this does not violate read-only.** The server still calls no Discord write endpoint. The only state it changes is a local file that the owner's own configuration would otherwise have held. Removing an entry or adding one changes what the server is allowed to read, which is a local permission, not a change to the Discord server. The invariant is written in section 5 and tested: `DiscordPort` stays read-only, and the store is a separate port that only writes the allowlist file.
- **Rev 3 amendment.** Forum channels are not eligible for the allowlist in v0.1 (the adapter cannot read forum posts; OQ-5 is deferred). Discovery still lists them, with `eligible: false` and a reason. The eligible add types are text and announcement.
- **Consequences.** Seven registered tools instead of four (TOOL_DESIGN must be revised). The confirm step relies on the owner keeping client tool approval on, because a model can call it (section 5, "Allowlist changes and client approval"). More code: verifier, store, proposal store, and their tests. The local file holds real names and ids, so it must never be committed (section 5, repository hygiene).

---

### ADR-0008: Low-level MCP `Server` instead of `McpServer` (rev 3)

- **Context.** `McpServer` validates tool input against the registered schema before the handler runs, and it reports a validation failure as a JSON-RPC protocol error. Section 6 requires every expected failure, including invalid input, to be a tool result with `isError: true`, so that the model can read the message and retry. A protocol error is also harder for some clients to show. Validation must also go through our own `safeParse` in `tools/registry.ts` (rule 6) and its messages must be sanitized (section 6).
- **Decision.** The server uses the low-level `Server` class from `@modelcontextprotocol/sdk` with `setRequestHandler` for `tools/list`, `tools/call`, `prompts/list`, and `prompts/get`. The registry validates input and maps every failure to a tool result. Unknown tool names and unknown prompts remain protocol errors (`McpError`), as section 6 says. Implementation stays as it is; this ADR records the deviation from the earlier plan, which named `McpServer` (section 3, `server.ts`).
- **Consequences.** We own the request wiring: tool listing (`inputSchema` via `z.toJSONSchema`), dispatch, and prompt handlers. The SDK's `McpServer` conveniences (automatic registration helpers, its validation path) are not used. Tests cover the wiring through the registry (`tests/unit/tools/tools.test.ts`, `tests/unit/server.test.ts`). If the SDK changes how `Server` handles errors, the change is caught there. Reverting to `McpServer` requires a new ADR and a test that invalid input still yields `isError`.

---

## 10. Rules for implementers

The reviewer checks each rule. A violation blocks merge.

1. `discord.js` is imported only from files under `src/discord/`. (Enforced by ESLint and a CI grep.)
2. `src/domain/` imports nothing from `discord.js`, `node:*` I/O modules, `process`, or `src/services|tools|discord|config|logging|store`. It reads no clock (`Date.now()`, `new Date()` without argument are forbidden there).
3. Domain functions are pure: same inputs, same outputs, no mutation of arguments, no randomness.
4. No `console.log`, `console.error`, `console.info`, or `process.stdout.write` in `src/`. Use the injected logger. Only `index.ts` may touch `process.stdin`/`process.stdout` (and only through the SDK transport).
5. Every tool is defined in `src/tools/` with a zod input schema and a non-empty `description` written for the model (what it returns, the limits, when to use it).
6. Every tool handler is wrapped by the registry, which validates input with `safeParse`. Handlers never trust raw `args`.
7. Every tool result goes through `ok` or `fail`. Handlers never throw to the SDK for expected failures.
8. Tool names are prefixed `discord_` and use snake_case. Names are stable once released.
9. The service layer loads the allowlist and checks it, and the guild id, before calling the port. A new tool that touches a channel must go through this check. Names are resolved only against the allowlist (A2).
10. `DiscordPort` exposes read methods only. No method name starts with `send`, `edit`, `delete`, `create`, `update`, `add`, `remove`, `ban`, `kick`, `set`, or `pin`.
11. The token is read only from `DISCORD_BOT_TOKEN`. It never appears in source, tests, fixtures, logs, errors, or tool output. Test fixtures use obviously fake values such as `test-token-not-real`.
12. Message content, author ids, author names, and channel names from the allowlist are never logged. Logs contain ids of channels and requests, counts, durations, and codes.
13. Every fetch loop has a page budget and a time budget. No unbounded `while (true)` over Discord pages.
14. Output is capped (items, excerpt length, total bytes) and truncation is reported in the payload. Budget exhaustion is never returned as `isError` (A1).
15. No DM or group DM channel is ever fetched or listed. The adapter rejects them.
16. Time is passed into functions as an argument (`now`). Only `index.ts` or `server.ts` reads the real clock.
17. Errors carry an `ErrorCode` from section 6. Raw discord.js or REST error objects are not returned to the client.
18. Dependencies are added with an exact or caret version in `package.json` and a lockfile update in the same commit. New runtime dependencies need a one-line justification in the PR.
19. Every public behavior change updates the CHANGELOG `Unreleased` section.
20. Each PR includes unit tests for new domain and service logic. Adapter changes include mapping tests with raw-shaped fixtures.
21. No file in the repository, including docs, examples, tests, and fixtures, contains a real token, guild id, channel id, role id, or member id from the maintainer's server, and never the local allowlist file. Examples use placeholders (section 5, repository hygiene).
22. `README.md` lists exactly the Discord permissions and intents the code requests, and documents the allowlist commands and the local file. A change to either updates the README in the same PR.
23. **Verifier.** The allowlist verifier is pure (rule 2 and 3) and takes a `GuildSnapshot`, the current allowlist, the cap, and `now`. It evaluates every check in section 5 and reports all of them. It makes no Discord call and does not short-circuit a failure that would be hidden by a later success.
24. **Verifier is the only way in.** An allowlist entry is added only by the confirm service after verification on a fresh snapshot. There is no direct "add" path in tools, config seeding aside (seed rules are in section 5 and are tested).
25. **Storage writer.** The store writes to a temp file in the same directory, flushes it, and renames it over the target. It never writes in place. It validates the full schema before writing. It refuses to overwrite a file it could not parse. It writes only the allowlist file. Commits are serialized in-process and the revision is re-checked inside the lock (rev 3; cross-process races are not handled in v0.1). It sets owner-only permissions (`0600`) where the platform supports it. It never returns the file path in tool output.
26. **Proposals.** Pending proposals are held in memory, bound to one action and one channel id, single use, and expire after 10 minutes. Confirm fails with `PROPOSAL_INVALID` if the proposal is unknown, expired, used, or if the file changed since the proposal (compare revision). Confirm never commits without re-verification. Confirm claims the proposal before its first await (rev 3). Only `CONFIRMATION_REQUIRED` and `ALLOWLIST_WRITE_FAILED` put it back; every other outcome consumes it.
27. **NSFW.** NSFW channels are refused in allowlisting (verifier) and at read time (adapter). Discovery omits them.
28. **Management tools never write to Discord.** `discord_propose_allowlist_change` and `discord_confirm_allowlist_change` call only read methods on `DiscordPort` and the store's `commit`. A test asserts it.
29. **Tool descriptions.** Each management tool description states that it changes only the local allowlist and that the confirm step needs the owner's approval. Descriptions follow TOOL_DESIGN section 4.

---

## 11. Open questions

### For the designer (technical)

- **OQ-1: Message Content intent and REST reads.** The `MessageContent` privileged intent is needed for the gateway. Confirm whether REST message fetches (`GET /channels/{id}/messages`) also return empty `content` without the intent, or whether the gateway toggle alone is enough. Also confirm the approval path and timeline for a server-count-based verification (100+ guilds). The design assumes the intent is required for v0.1 regardless.
- **OQ-2: Minimum Node version. Closed (owner decision).** Minimum Node.js was set to 20 in revision 2 and superseded by OQ-12 (minimum 24). Node 18 is past end of life (April 2025) and is not supported.
- **OQ-3: MCP SDK input validation behavior.** Confirm how the installed SDK version handles schema validation failures (protocol error vs `isError` result). The design validates in our registry wrapper either way, but the observed client-facing behavior should be verified and documented.
- **OQ-4: Gateway login in v0.1.** Logging in with `Client` opens a gateway connection just to fill the cache. Alternative: use the `REST` class and the REST routes only, which avoids the gateway entirely. Decide after checking whether `channel.messages.fetch`, thread listing, and the `@everyone` permission read need the cache. Trade-off: `Client` offers typed channel objects; REST is lighter. Discovery and visibility classification make the cache more necessary than before.
- **OQ-5: Threads and forums. Deferred (rev 3).** Forum channels are not eligible for the allowlist in v0.1, because the adapter cannot read forum posts or threads. Discovery lists them with `eligible: false`. Support channels are often forum channels or threads. Decide whether `discord_find_unanswered_questions` must scan active and archived threads under an allowlisted forum, and whether archived threads need `ReadMessageHistory` only. Confirm the endpoints (active threads listing) and their pagination.
- **OQ-6: Question detection quality.** The heuristic (question mark, interrogative word, no reply) will have false positives such as "?" in code or jokes. Decide whether v0.1 ships the heuristic alone or also returns a `confidence` field. Language coverage: English and Spanish are proposed.
- **OQ-7: "Reply" detection.** Discord replies set `message_reference`. Many answers are plain messages without a reference. The rule in section 4 (a later non-bot message from another member within 48 hours counts as an answer) is the current default. Confirm it, or require a reference only.
- **OQ-8: Author identity in output. Closed (A3).** Per-call ordinal labels (`user_1`, `bot_1`) replace the salted pseudonym. No secret is needed, and the domain stays pure.
- **OQ-9: Discord rate-limit budgets.** discord.js handles 429 and per-route buckets. Confirm that the default retry behavior is acceptable for a 20 s wall-clock budget, and whether the `rest` retry options should be set explicitly.
- **OQ-10: Structured output.** Whether to also emit `structuredContent` with an output schema for each tool. Clients vary in support; text JSON is the baseline and stays so in v0.1.
- **OQ-11: Draft announcement as prompt. Closed (A6).** `draft_announcement` is an MCP prompt. It takes facts and style notes and returns instructions. No Discord access.
- **OQ-12: Node floor. Closed (owner decision, 10 December 2026).** Node 20 reached end of life on 30 April 2026 and Node 22 receives only security fixes until April 2027. Minimum Node.js is **24**, LTS with support until April 2028. Written into `package.json` `engines` when the project is scaffolded.
- **OQ-13: Threads as allowlist entries.** v0.1 refuses threads as allowlist entries (verifier check 3). Allowlisting a forum or text parent covers its threads. Confirm, or allow threads as entries in v0.2.

### For the user (product and operations)

- **UQ-1: Server size and verification.** Is the server one guild, and will it stay under 100 guilds? This decides whether the privileged intent approval is a real concern for a self-hosted, single-guild bot.
- **UQ-2: Which channels are support channels?** Provide the channel names and whether they are forums or text channels. Can now be answered through discovery at runtime (`discord_discover_channels`) instead of environment variables.
- **UQ-3: Are you comfortable sending message excerpts (up to 280 characters) to your MCP client's model?** If not, v0.1 needs a counts-only mode for recent messages and unanswered questions.
- **UQ-4: License.** MIT (simplest, common for community tools) or Apache-2.0 (explicit patent grant)? Assumed MIT until decided.
- **UQ-5: Language of user-facing output.** Tool descriptions and error messages are in English. Is Spanish output needed for the community's posts, or is that left to the model at drafting time?
- **UQ-6: Hosting and audience.** Confirm that v0.1 is for local use only (clone and run), and that the repository will be public from the first commit. This affects whether `SECURITY.md` and a disclosure process are needed on day one (assumed yes).
- **UQ-7: Future writes.** Is there a specific write action you expect to add later (for example, posting a drafted announcement)? If yes, it will get its own ADR with confirmation rules, and it may change the permission set you grant the bot.
- **UQ-8: Confirmation mechanism.** Assumed default: the confirm step is an MCP tool, protected by the two-step design and by the owner keeping client tool approval on (section 5). The alternative is an out-of-band confirmation through a local CLI command that the model cannot call. Owner to choose; the CLI option would replace `discord_confirm_allowlist_change` with a command and add a CLI entry point.
- **UQ-9: Same-name channels.** Assumed default: refuse an add whose name equals an allowlisted channel's name, even across categories (`CHANNEL_NAME_COLLISION`). Alternative: allow it and rely on `CHANNEL_AMBIGUOUS`.

---

## 12. Change log

Revision 2 of this document. Each change cites the decision that caused it. A1 to A7 are the designer amendments accepted by the owner; "Owner 1" to "Owner 4" refer to the owner decision groups in the revision request.

| Section | Change | Caused by |
|---|---|---|
| Status, 1 | Revision 2 status; Non-goals reworded (writes to Discord vs local allowlist file; persistence beyond the allowlist file; no NSFW; no threads as entries) | Owner 3d, Owner 3e |
| 1 | Discovery and allowlist-change tools added to scope | Owner 3a, Owner 3b |
| 1 | Roadmap note: `review_channel` prompt deferred to v0.2 | A5 (deferred by owner) |
| 1 | `draft_announcement` recorded as an MCP prompt | A6 |
| 2 | `store/` layer added; services depend on `AllowlistStore` port; domain holds allowlist verifier | Owner 3c, Owner 3e |
| 3 | Directory layout: `store/`, `config/paths.ts`, allowlist tools and service, verifier, fixtures; `.gitignore` entries | Owner 3c, Owner 4 |
| 4 | Example uses `channels` (not `channel_ids`); allowlist loaded from store, not `cfg`; mention rewrite and labels in output step | A2, A3, A4 |
| 5 | Secrets unchanged; allowlist path per OS, `DISCORD_ALLOWLIST_PATH`, file format, precedence, seed, cap, corrupt-file rule | Owner 3c |
| 5 | Empty allowlist is valid at startup (previously startup failed) | Owner 3c |
| 5 | Discovery, proposal, confirm flow; verification table; visibility classification; NSFW refusal | Owner 3a, 3b |
| 5 | Read-only invariant: local allowlist writes are not Discord writes | Owner 3d |
| 5 | Privacy: per-call labels, no pseudonym, mention rewriting, discovery disclosure | A3, A4, Owner 3a |
| 5 | Client approval risk for confirm tool | Owner 3b (decision, risk made explicit) |
| 5 | Public repository hygiene section | Owner 4 |
| 5 | Limits: 50 allowlist entries, 20 pending proposals | A7, Owner 3b |
| 6 | Error codes: `BUDGET_EXCEEDED` removed; `CHANNEL_AMBIGUOUS` added; new codes for verification, confirm, and write outcomes; `CHANNEL_NOT_ALLOWED` covers NSFW | A1, A2, Owner 3e |
| 6 | Sanitization hides local paths | Owner 3c, Owner 4 |
| 6 | Shutdown discards pending proposals; crash during write leaves old or new file | Owner 3c |
| 7 | Testability rows for verifier, store, and services; `DiscordPort` returns `ChannelSnapshot`; `AllowlistStore` port | Owner 3e |
| 8 | CI Node matrix starts at Node 20; checklist includes real-id scan | Owner 2, Owner 4 |
| 9 | ADR-0001 minimum Node 20 | Owner 2 |
| 9 | ADR-0003 updated to new tool surface and to a non-Discord write scope | Owner 3, A5 (deferred), A6 |
| 9 | ADR-0005 covers verification and snapshot collection | Owner 3e |
| 9 | ADR-0007 added (runtime allowlist, verification, two-step, why not a Discord write) | Owner 3d |
| 10 | Rule 9 resolves names against allowlist; rule 12 covers channel names; rules 14, 17 updated; rule 21 covers all real ids and the allowlist file; rule 22 covers allowlist docs; rules 23 to 29 added (verifier, storage writer, proposals, NSFW, management tools, tool descriptions) | A1, A2, Owner 3e, Owner 4 |
| 11 | OQ-2 closed (Node 20); OQ-8 closed (A3); OQ-11 closed (A6); OQ-7 default stated; OQ-12 and OQ-13 added; UQ-2 can use discovery; UQ-8 and UQ-9 added | Owner 2, A3, A6, Owner 3b, Owner 3e, Owner 4 |
| Status, 3 | Revision 3 (review fixes) | Code review findings on rev 2 implementation |
| 5 | Forum channels removed from add-eligible types (check 3); discovery lists them with `eligible: false` and `reason`; OQ-5 deferred | Review finding 4 |
| 5 | Store: in-process commit lock, revision re-checked inside it; full-file schema validation before write; cross-process races not handled in v0.1 | Review findings 2, 6 |
| 5, 10 (rule 26) | Confirm claims the proposal before its first await; only CONFIRMATION_REQUIRED and ALLOWLIST_WRITE_FAILED restore it | Review finding 1 |
| 6 | Every client-facing text passes `sanitizeText`; unknown parameter names and enum values are not echoed; INTERNAL cause goes to stderr | Review findings 3, 7 |
| 3, 9 | `.gitignore` covers `*.tmp` and `.allowlist*.tmp`; ADR-0008 (low-level `Server` instead of `McpServer`) | Review findings 5, 8 |
| 12 | Cleanup pass, no behavior change: shared helpers and efficiency fixes in code. Deferred items recorded below | Code cleanup review |

### Deferred cleanup

Recorded by the cleanup pass. Each is a structural change that needs its own decision.

- Model-facing hint text (`BUDGET_HINTS`, size and item hints, tool descriptions) lives in domain and services. Move it to the tool layer.
- A `DiscordPort` decorator that enforces the allowlist on every read. Today the services enforce it.
- A single runtime object for dependencies. `ServiceContext`, `ToolDeps` and `ServerDeps` are still passed separately.
- Extract the pending proposal store to its own module. It still lives inside `services/allowlist.ts`.
- The raw discord mapping layer (`src/discord/mapping.ts`) duplicates the domain types.
