// Allowlist file location per OS (ARCHITECTURE section 5). Platform and home directory are injected.
// The values read here must already be trimmed: config.ts trims them in its schema.
import path from "node:path";
import { configInvalid } from "../errors.js";

const APP_DIR = "mcp-discord-connect";
const FILE_NAME = "allowlist.json";

function pathFor(platform: NodeJS.Platform): typeof path.posix {
  return platform === "win32" ? path.win32 : path.posix;
}

export function resolveAllowlistPath(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  homedir: string,
): string {
  const p = pathFor(platform);
  const override = env.DISCORD_ALLOWLIST_PATH;
  if (override) {
    if (!p.isAbsolute(override)) {
      throw configInvalid("DISCORD_ALLOWLIST_PATH must be an absolute path.");
    }
    return override;
  }

  if (platform === "win32") {
    const appData = env.APPDATA || p.join(homedir, "AppData", "Roaming");
    return p.join(appData, APP_DIR, FILE_NAME);
  }
  if (platform === "darwin") {
    return p.join(homedir, "Library", "Application Support", APP_DIR, FILE_NAME);
  }
  const xdg = env.XDG_CONFIG_HOME;
  const base = xdg && p.isAbsolute(xdg) ? xdg : p.join(homedir, ".config");
  return p.join(base, APP_DIR, FILE_NAME);
}
