import { describe, expect, it } from "vitest";
import { loadConfig } from "../../../src/config/config.js";
import { resolveAllowlistPath } from "../../../src/config/paths.js";
import { AppError } from "../../../src/errors.js";
import { GUILD_ID } from "../../fakes/fixtures.js";

const TOKEN = "test-token-not-real";
const HOME = "/home/owner";
const base = { DISCORD_BOT_TOKEN: TOKEN, DISCORD_GUILD_ID: GUILD_ID };

function configError(fn: () => unknown): AppError {
  try {
    fn();
  } catch (err) {
    if (err instanceof AppError) return err;
    throw err;
  }
  throw new Error("expected loadConfig to throw");
}

describe("loadConfig", () => {
  it("parses required variables and resolves the default path on Linux", () => {
    const cfg = loadConfig(base, "linux", HOME);
    expect(cfg).toMatchObject({ token: TOKEN, guildId: GUILD_ID, seedChannelIds: [] });
    expect(cfg.allowlistPath).toBe("/home/owner/.config/mcp-discord-connect/allowlist.json");
    expect(Object.isFrozen(cfg)).toBe(true);
  });

  it("names the variable but never its value when the token is missing or empty", () => {
    const missing = configError(() => loadConfig({ DISCORD_GUILD_ID: GUILD_ID }, "linux", HOME));
    expect(missing.code).toBe("CONFIG_INVALID");
    expect(missing.message).toContain("DISCORD_BOT_TOKEN");
    const empty = configError(() => loadConfig({ ...base, DISCORD_BOT_TOKEN: "   " }, "linux", HOME));
    expect(empty.message).toContain("DISCORD_BOT_TOKEN");
    expect(empty.message).not.toContain(TOKEN);
  });

  it("rejects a malformed guild id and says what is expected", () => {
    const err = configError(() => loadConfig({ ...base, DISCORD_GUILD_ID: "my-guild" }, "linux", HOME));
    expect(err.message).toContain("DISCORD_GUILD_ID");
    expect(err.message).toContain("17 to 20 digits");
    expect(err.message).not.toContain("my-guild");
  });

  it("parses seed ids, ignoring blanks and spaces", () => {
    const cfg = loadConfig({ ...base, DISCORD_ALLOWED_CHANNEL_IDS: " 100000000000000001 ,, 100000000000000002 " }, "linux", HOME);
    expect(cfg.seedChannelIds).toEqual(["100000000000000001", "100000000000000002"]);
  });

  it("rejects invalid, duplicate and over-cap seed lists", () => {
    expect(configError(() => loadConfig({ ...base, DISCORD_ALLOWED_CHANNEL_IDS: "general" }, "linux", HOME)).code).toBe("CONFIG_INVALID");
    expect(configError(() => loadConfig({ ...base, DISCORD_ALLOWED_CHANNEL_IDS: "100000000000000001,100000000000000001" }, "linux", HOME)).message).toContain("duplicate");
    const fifty1 = Array.from({ length: 51 }, (_, i) => `1000000000000${String(i).padStart(4, "0")}`).join(",");
    expect(configError(() => loadConfig({ ...base, DISCORD_ALLOWED_CHANNEL_IDS: fifty1 }, "linux", HOME)).message).toContain("more than 50");
    const fifty = Array.from({ length: 50 }, (_, i) => `1000000000000${String(i).padStart(4, "0")}`).join(",");
    expect(loadConfig({ ...base, DISCORD_ALLOWED_CHANNEL_IDS: fifty }, "linux", HOME).seedChannelIds).toHaveLength(50);
  });

  it("uses the override path when it is absolute and refuses a relative one", () => {
    expect(loadConfig({ ...base, DISCORD_ALLOWLIST_PATH: "/srv/owner/list.json" }, "linux", HOME).allowlistPath).toBe("/srv/owner/list.json");
    const relative = configError(() => loadConfig({ ...base, DISCORD_ALLOWLIST_PATH: "list.json" }, "linux", HOME));
    expect(relative.code).toBe("CONFIG_INVALID");
    expect(relative.message).toContain("absolute");
  });
});

describe("resolveAllowlistPath per OS", () => {
  it("uses APPDATA on Windows", () => {
    expect(resolveAllowlistPath({ APPDATA: "C:\\Users\\example\\AppData\\Roaming" }, "win32", "C:\\Users\\example")).toBe(
      "C:\\Users\\example\\AppData\\Roaming\\mcp-discord-connect\\allowlist.json",
    );
  });

  it("falls back to the home folder on Windows when APPDATA is unset", () => {
    expect(resolveAllowlistPath({}, "win32", "C:\\Users\\example")).toBe("C:\\Users\\example\\AppData\\Roaming\\mcp-discord-connect\\allowlist.json");
  });

  it("uses Application Support on macOS", () => {
    expect(resolveAllowlistPath({}, "darwin", "/Users/isma")).toBe(
      "/Users/isma/Library/Application Support/mcp-discord-connect/allowlist.json",
    );
  });

  it("honours XDG_CONFIG_HOME on Linux, and ignores it when relative or unset", () => {
    expect(resolveAllowlistPath({ XDG_CONFIG_HOME: "/data/cfg" }, "linux", HOME)).toBe("/data/cfg/mcp-discord-connect/allowlist.json");
    expect(resolveAllowlistPath({ XDG_CONFIG_HOME: "relative" }, "linux", HOME)).toBe("/home/owner/.config/mcp-discord-connect/allowlist.json");
  });
});
