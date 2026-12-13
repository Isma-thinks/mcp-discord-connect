import { describe, expect, it } from "vitest";
import { AppError, sanitizeText, toClientFailure } from "../../../src/errors.js";
import { createLogger, redactSecrets } from "../../../src/logging/logger.js";
import { mapDiscordError } from "../../../src/discord/errors.js";

const TOKEN = "test-token-not-real";
// Built from parts so no single literal looks like a real token to secret scanners.
const SHAPED = ["MTIzNDU2Nzg5MDEyMzQ1Njc4", "GabcdE", "abcdefghijklmnopqrstuvwxyz123456"].join(".");
const SECRETS = [TOKEN];

describe("redaction", () => {
  it("masks the configured token, token-shaped strings, and Bot headers", () => {
    const out = redactSecrets(`token=${TOKEN} shaped=${SHAPED} header=Bot MTIzNDU2Nzg5MDEyMzQ1Njc4abcdefghijkl`, SECRETS);
    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain(SHAPED);
    expect(out).not.toContain("MTIzNDU2Nzg5MDEyMzQ1Njc4abcdefghijkl");
  });
});

describe("logger", () => {
  it("writes one JSON line per call through the sink, with redaction applied to every field", () => {
    const lines: string[] = [];
    const log = createLogger({ sink: (l) => lines.push(l), secrets: SECRETS, now: () => 0 });
    log.info("call", { detail: `leaked ${TOKEN}` });
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(TOKEN);
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({ level: "info", msg: "call", detail: "leaked [REDACTED]" });
  });

  it("honours the minimum level and keeps child bindings", () => {
    const lines: string[] = [];
    const log = createLogger({ level: "warn", sink: (l) => lines.push(l), secrets: [], now: () => 0 });
    log.info("hidden");
    log.child({ tool: "discord_list_channels" }).warn("shown");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({ tool: "discord_list_channels", msg: "shown" });
  });
});

describe("client-safe failures", () => {
  it("formats an AppError as CODE: message and removes a token echoed in the message", () => {
    const failure = toClientFailure(new AppError("CHANNEL_NOT_ALLOWED", `"${TOKEN}" does not match`), SECRETS, "abc123");
    expect(failure.code).toBe("CHANNEL_NOT_ALLOWED");
    expect(failure.text.startsWith("CHANNEL_NOT_ALLOWED: ")).toBe(true);
    expect(failure.text).not.toContain(TOKEN);
  });

  it("returns the fixed INTERNAL text with the request id and no raw detail", () => {
    const failure = toClientFailure(new Error(`boom ${TOKEN} at /srv/secret/path.json`), SECRETS, "3f2a9c");
    expect(failure.code).toBe("INTERNAL");
    expect(failure.text).toBe("INTERNAL: Internal error. See server stderr for request id 3f2a9c. Report this to the server owner.");
  });

  it("replaces local file paths in messages", () => {
    expect(sanitizeText("cannot read C:\\Users\\example\\allowlist.json", [])).toContain("[LOCAL_PATH]");
    expect(sanitizeText("cannot read /home/owner/allowlist.json", [])).toContain("[LOCAL_PATH]");
  });

  it("maps Discord error codes without forwarding the raw object", () => {
    const raw = { code: 10003, headers: { Authorization: `Bot ${TOKEN}` } };
    const mapped = mapDiscordError(raw, "100000000000000001");
    expect(mapped.code).toBe("CHANNEL_NOT_FOUND");
    expect(mapped.message).not.toContain(TOKEN);
    expect(mapDiscordError({ code: 50001 }, "100000000000000001").code).toBe("ACCESS_DENIED");
    expect(mapDiscordError({ code: 50013 }, "100000000000000001").code).toBe("PERMISSION_DENIED");
    expect(mapDiscordError({ status: 429 }).code).toBe("RATE_LIMITED");
    expect(mapDiscordError({ status: 503 }).code).toBe("DISCORD_UNAVAILABLE");
    expect(mapDiscordError({ code: "ECONNRESET" }).code).toBe("DISCORD_UNAVAILABLE");
    expect(mapDiscordError({ code: 99999 }).code).toBe("INTERNAL");
  });
});
