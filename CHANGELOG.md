# Changelog

All notable changes to this project are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html). While the version is `0.x`, a minor release may include breaking changes to tool names or schemas; these are listed here.

## [Unreleased]

### Added

- MCP server over stdio with seven tools: `discord_list_channels`, `discord_get_recent_messages`, `discord_channel_activity_stats`, `discord_find_unanswered_questions`, `discord_discover_channels`, `discord_propose_allowlist_change`, `discord_confirm_allowlist_change`.
- MCP prompt `draft_announcement` (text only, no Discord access).
- Deny-by-default channel allowlist stored in a local file, with a seed from `DISCORD_ALLOWED_CHANNEL_IDS`.
- Two-step allowlist changes: propose returns a single-use proposal id that expires after 10 minutes; confirm re-verifies on a fresh snapshot and writes atomically.
- Output caps (100 messages, 280-character excerpts, 32 KB payload, 50 items, 200 discovered channels) with explicit truncation reporting.
- Per-call member labels (`user_1`, `bot_1`) and rewriting of raw mentions.
- README: banner, badges, example questions, two demo images drawn from real tool results, a quick start, and Mermaid diagrams of the architecture and the allowlist flow.

### Changed

- Forum channels are not eligible for the allowlist in v0.1. Discovery lists them with `eligible: false` and a `reason`.
- Confirm claims a proposal before it commits; a concurrent confirm with the same `proposal_id` fails with `PROPOSAL_INVALID`.
- Allowlist commits are serialized in-process and re-check the revision under the lock. Cross-process races are not handled in v0.1.
- Input validation messages no longer echo unknown parameter names or enum values.

### Security

- Every error text sent to the client is sanitized, including input validation and prompt errors.
- Read-only against Discord: no Discord write endpoint is called. NSFW channels, DMs, and threads as allowlist entries are refused.
- The bot token is read only from `DISCORD_BOT_TOKEN` and is redacted from errors and logs.
