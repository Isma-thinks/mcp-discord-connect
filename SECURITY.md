# Security Policy

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's private vulnerability reporting on this repository (Security tab, "Report a vulnerability"). Include the version, the steps to reproduce, and the impact. Do not include a real bot token, real guild or channel ids, or the contents of your allowlist file.

## Handling of secrets

- The bot token is read only from the `DISCORD_BOT_TOKEN` environment variable. It is not accepted as a command-line argument and is not written to logs, errors, or tool output.
- `.env` files and allowlist files are git-ignored. Do not commit them.
- Rotate the bot token in the Discord Developer Portal if you suspect it has leaked.
