<p align="center">
  <img src="docs/assets/banner.svg" alt="mcp-discord-connect: ask Claude about your Discord server. Read-only, allowlisted, local." width="100%">
</p>

<p align="center">
  <a href="https://github.com/Isma-thinks/mcp-discord-connect/actions/workflows/ci.yml"><img src="https://github.com/Isma-thinks/mcp-discord-connect/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D24-339933" alt="Node.js 24 or later">
  <img src="https://img.shields.io/badge/MCP-stdio-7b86ff" alt="MCP over stdio">
</p>

# mcp-discord-connect

A local [Model Context Protocol](https://modelcontextprotocol.io) server that lets you, the community owner, ask an MCP client (Claude Code, Claude Desktop, or any stdio client) questions about your Discord server: what members asked, how busy a channel is, which questions went unanswered, and what to write in an announcement.

It is **read-only against Discord**. The server never sends, edits, deletes, pins, reacts, or changes roles or permissions. The only thing it writes is its own local allowlist file, and only after you approve a change.

Status: v0.1 (unreleased). Distributed as a git repository: clone, install, build. It is not published to npm.

## What you can ask

- "How busy has #general been over the last two weeks? Who posts most?"
- "Which questions in #support went unanswered this week?"
- "Read the last 30 messages in #feedback and group them by topic."
- "Which channels exist that you can't read yet? Add #announcements."
- "Draft a friendly announcement for Friday's game night."

## See it in action

<p align="center">
  <img src="docs/assets/demo-activity.svg" alt="Claude Code calls discord_channel_activity_stats for one channel over 30 days: 9 messages from 3 distinct members, most of them in the week after a server relaunch." width="85%">
</p>

<p align="center">
  <img src="docs/assets/demo-allowlist.svg" alt="Claude Code proposes adding a channel to the allowlist and shows a verification report with 8 of 8 checks passed. Nothing changes until the owner says yes." width="85%">
</p>

Both images are drawn from real tool results on a small community server, with ids removed. Member names never leave the server: each call labels members `user_1`, `user_2`, and so on.

## Quick start

1. **Create the bot.** In the [Discord Developer Portal](https://discord.com/developers/applications), add a bot, enable the **Message Content** intent, and invite it with only **View Channels** and **Read Message History** ([details](#discord-setup)).
2. **Install.**

   ```bash
   git clone https://github.com/Isma-thinks/mcp-discord-connect.git
   cd mcp-discord-connect
   npm ci
   npm run build
   ```

3. **Register it in Claude Code.** Replace the placeholders, and keep the token out of any committed file:

   ```bash
   claude mcp add discord -e DISCORD_BOT_TOKEN=your-token -e DISCORD_GUILD_ID=your-server-id -- node /path/to/mcp-discord-connect/dist/index.js
   ```

   Claude Code stores the token in its own configuration. The command can also stay in your shell history, so clear it if that matters to you, or use the [JSON configuration](#configuration) instead.

4. **Choose what it may read.** Ask Claude "which channels can you see?", then "add #general". Each addition needs your explicit yes ([how](#allowlist-who-can-be-read)).
5. **Ask away.**

## How it works

```mermaid
flowchart LR
    you([You]) --> client["MCP client<br/>Claude Code, Claude Desktop"]
    client <-- "stdio" --> server["mcp-discord-connect<br/>(runs on your machine)"]
    server -- "read only" --> discord[("Discord API")]
    server <-- "local file" --> allow[("allowlist.json")]
```

The server talks to your MCP client over stdio and has no network listener. It reads from Discord only when a tool is called, and only from allowlisted channels. Tool results go to the model your client uses, so allowlist only channels you are comfortable sharing with it.

## Requirements

- Node.js 24 or later.
- A Discord application with a bot added to your server (setup below).

## Install

```bash
git clone https://github.com/Isma-thinks/mcp-discord-connect.git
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

```mermaid
sequenceDiagram
    actor Owner
    participant Model as MCP client and model
    participant Server as mcp-discord-connect
    Owner->>Model: "Add the art channel"
    Model->>Server: discord_discover_channels
    Server-->>Model: channels, eligibility
    Model->>Server: discord_propose_allowlist_change
    Server-->>Model: verification report + proposal_id
    Model->>Owner: report, nothing changed yet
    Owner->>Model: "yes"
    Model->>Server: discord_confirm_allowlist_change(proposal_id)
    Server->>Server: re-check, then atomic write of allowlist.json
    Server-->>Model: committed
```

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
