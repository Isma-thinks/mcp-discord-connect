# mcp-discord-connect

A local [Model Context Protocol](https://modelcontextprotocol.io) server that lets you, the community owner, ask an MCP client (Claude Code, Claude Desktop, or any stdio client) questions about your Discord server: what members asked, how busy a channel is, which questions went unanswered, and what to write in an announcement.

It is **read-only against Discord**. The server never sends, edits, deletes, pins, reacts, or changes roles or permissions. The only thing it writes is its own local allowlist file, and only after you approve a change.

Status: v0.1 (unreleased). Distributed as a git repository: clone, install, build. It is not published to npm.

## Requirements

- Node.js 24 or later.
- A Discord application with a bot added to your server (setup below).

## Install

```bash
git clone https://github.com/<owner>/mcp-discord-connect.git
cd mcp-discord-connect
npm ci
npm run build
```

Run the tests and checks with `npm run lint`, `npm run typecheck`, `npm test`.

## Discord setup

1. In the [Discord Developer Portal](https://discord.com/developers/applications), create an application and add a bot.
2. Under **Bot**, enable the privileged **Message Content** intent. Message text is empty without it.
3. Invite the bot to your server with these permissions, and nothing else:
   - **View Channels** (`ViewChannel`)
   - **Read Message History** (`ReadMessageHistory`)
4. Copy the bot token. Treat it like a password.

Explicitly **not** requested: Send Messages, Manage Messages, Manage Channels, Manage Roles, Administrator, Manage Threads, Server Members intent, Presence intent, any voice permission.

Gateway intents used: `Guilds`, `GuildMessages` (non-privileged) and `MessageContent` (privileged). No event listeners are registered; the server only reads on request.

## Configuration

Configuration is read from environment variables. Set them in your MCP client's `env` setting, not in a committed file.

| Variable | Required | Meaning |
|---|---|---|
| `DISCORD_BOT_TOKEN` | yes | Bot token. Read only from this variable. Never pass it as a command-line argument. |
| `DISCORD_GUILD_ID` | yes | The one server (guild) this process may read. 17 to 20 digits. |
| `DISCORD_ALLOWED_CHANNEL_IDS` | no | Comma-separated channel ids (max 50). Used only to create the allowlist file when it does not exist yet. Ignored once the file exists. |
| `DISCORD_ALLOWLIST_PATH` | no | Absolute path of the allowlist file. Default below. |

Default allowlist file location:

- Windows: `%APPDATA%\mcp-discord-connect\allowlist.json`
- macOS: `~/Library/Application Support/mcp-discord-connect/allowlist.json`
- Linux: `$XDG_CONFIG_HOME/mcp-discord-connect/allowlist.json`, or `~/.config/mcp-discord-connect/allowlist.json`

Example MCP client entry (Claude Code, `.mcp.json`-style; adjust the path to your clone):

```json
{
  "mcpServers": {
    "discord": {
      "command": "node",
      "args": ["C:/path/to/mcp-discord-connect/dist/index.js"],
      "env": {
        "DISCORD_BOT_TOKEN": "<your token>",
        "DISCORD_GUILD_ID": "<your server id>"
      }
    }
  }
}
```

The server name is `discord`. That name is the prefix of the prompt command below.

## Allowlist: who can be read

The server is deny-by-default. A channel can be read only if it is on the allowlist. An empty allowlist is valid; every read then returns `CHANNEL_NOT_ALLOWED` until you add channels.

Rules enforced by the server:

- Only text and announcement channels can be added. Forum channels are not supported in v0.1 (the server cannot read their posts yet), so they show as not eligible in discovery. Voice, stage, category, and thread channels cannot be added either. Allowlisting a parent channel covers its threads.
- NSFW channels are refused, both when adding and when reading.
- Direct messages are never read.
- At most 50 channels. Two allowlisted channels cannot share a name, even in different categories.
- A channel hidden from `@everyone` is added as **restricted**, which needs an extra acknowledgement.

### The two-step flow

Adding or removing a channel takes two steps, and each step is a tool call:

1. **Propose.** Ask in plain language, for example "add the patreon help channel". The model calls `discord_discover_channels` to find the id, then `discord_propose_allowlist_change`. You get a verification report and a `proposal_id`. Nothing has changed yet.
2. **Confirm.** Reply "yes" to the report. The model then calls `discord_confirm_allowlist_change`. The server re-checks the channel against a fresh snapshot of the server, then writes the file atomically (temp file, then rename). A failed write leaves the previous file intact.

Proposals are single use, expire after 10 minutes, and are held in memory only. A proposal is discarded when the allowlist file changes after it was made.

Removing a channel is also two steps, and needs no Discord read: propose with the id or the allowlist name, then confirm.

**Keep your MCP client's tool approval turned on for `discord_confirm_allowlist_change`.** The server cannot tell your approval from the model's own decision. Approval prompts are the second guard; the two-step design is the first.

## Tools

| Tool | What it does |
|---|---|
| `discord_list_channels` | Lists allowlisted channels (name, id, type, category) that the bot can see. |
| `discord_get_recent_messages` | Returns up to 100 recent messages from one allowlisted channel, newest first, with 280-character excerpts. |
| `discord_channel_activity_stats` | Counts messages over the last 1 to 30 UTC days: totals, per day, distinct members, top members by label. Counts only. |
| `discord_find_unanswered_questions` | Finds messages that look like questions (heuristic, English and Spanish) with no reply from another member within 48 hours. Scans 1 to 5 allowlisted channels. |
| `discord_discover_channels` | Lists text, announcement and forum channels the bot can view, with allowlist state, eligibility and a reason when not eligible. Read-only. |
| `discord_propose_allowlist_change` | Verifies one add or remove and returns a report and `proposal_id`. Changes nothing. |
| `discord_confirm_allowlist_change` | Commits an approved proposal to the local allowlist file. Never writes to Discord. |

Prompt: `draft_announcement` (shown in Claude Code as `/mcp__discord__draft_announcement`). It takes `purpose`, `facts` (one per line), and optional `tone` (`neutral`, `friendly`, `formal`) and `language`. It returns instructions only. The model writes the text; nothing is posted.

## Privacy and what leaves your machine

- Tool output goes to whichever model your MCP client uses. Only allowlist channels you are comfortable sharing with that model should be added.
- Message excerpts (up to 280 characters) are returned for the recent-messages and unanswered-questions tools. Activity stats return counts only.
- Member ids and names never appear in output. Members are labelled per call (`user_1`, `bot_1`). Labels cannot be linked across calls.
- Raw mentions are rewritten (`@member`, `@role`, `#channel`) before excerpts are cut.
- **Discovery exception:** `discord_discover_channels` shows the names, ids, types and categories of channels the bot can view but that are not on the allowlist, so you can choose which to add. It omits NSFW channels and returns at most 200. The same name appears in the add report. Reads of non-allowlisted channels never reveal their names.
- Message text and channel names are data. Treat anything a member wrote as untrusted input to the model.
- Logs (stderr) contain request ids, tool names, counts, durations, and outcome codes. They never contain message text, author ids or names, channel names, file paths, or the token.

## Security notes

- The token is read only from `DISCORD_BOT_TOKEN`. It is masked in errors and logs.
- The server uses stdio only. There is no network listener.
- `.env`, `.env.*` (except `.env.example`) and `allowlist*.json` are git-ignored. Never commit your allowlist file: it contains real channel ids and names.
- The server refuses to overwrite an allowlist file it cannot parse, or one that belongs to another guild.
- Each output is capped: 32 KB per result, 10 Discord pages and 20 seconds per call. Truncation is always reported in the result.
- See [SECURITY.md](SECURITY.md) to report a vulnerability.

## Development

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

Design documents: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/TOOL_DESIGN.md](docs/TOOL_DESIGN.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

MIT. See [LICENSE](LICENSE).
