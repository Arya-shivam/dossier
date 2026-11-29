import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { isPasswordHash, verifyPassword } from "@/lib/auth/password-hash";

import {
  applyDesktopEnvDefaults,
  consumeDesktopLaunchToken,
  defaultDesktopDataDir,
  DESKTOP_LOCKED_PASSWORD_HASH,
  ensureDesktopSecret,
  isDesktopMode,
  resetDesktopLaunchTokenForTests,
} from "./desktop-bootstrap";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(path.join(os.tmpdir(), "dossier-desktop-test-"));
  resetDesktopLaunchTokenForTests();
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("desktop-bootstrap", () => {
  it("detects DOSSIER_DESKTOP mode strictly", () => {
    expect(isDesktopMode({ DOSSIER_DESKTOP: "1" })).toBe(true);
    expect(isDesktopMode({ DOSSIER_DESKTOP: " true " })).toBe(true);
    expect(isDesktopMode({ DOSSIER_DESKTOP: "0" })).toBe(false);
    expect(isDesktopMode({ DOSSIER_DESKTOP: "false" })).toBe(false);
    expect(isDesktopMode({})).toBe(false);
  });

  it("resolves OS-native AppData directories", () => {
    expect(defaultDesktopDataDir("win32", { APPDATA: "C:\\Users\\alice\\AppData\\Roaming" }, "C:\\Users\\alice")).toBe(
      path.join("C:\\Users\\alice\\AppData\\Roaming", "me.aien.dossier"),
    );
    expect(defaultDesktopDataDir("darwin", {}, "/Users/alice")).toBe(
      path.join("/Users/alice", "Library", "Application Support", "me.aien.dossier"),
    );
    expect(defaultDesktopDataDir("linux", { XDG_DATA_HOME: "/home/alice/.data" }, "/home/alice")).toBe(
      path.join("/home/alice/.data", "me.aien.dossier"),
    );
  });

  it("generates and persists a reusable desktop-secret on first launch", () => {
    const first = ensureDesktopSecret(tempDir);
    expect(first.length).toBeGreaterThanOrEqual(48);
    expect(readFileSync(path.join(tempDir, "desktop-secret"), "utf8").trim()).toBe(first);

    // Subsequent boots reuse the exact same secret so encrypted DB columns stay readable.
    expect(ensureDesktopSecret(tempDir)).toBe(first);
  });

  it("provides a valid but unmatchable locked password hash sentinel", async () => {
    expect(isPasswordHash(DESKTOP_LOCKED_PASSWORD_HASH)).toBe(true);
    expect(await verifyPassword("", DESKTOP_LOCKED_PASSWORD_HASH)).toBe(false);
    expect(await verifyPassword("password", DESKTOP_LOCKED_PASSWORD_HASH)).toBe(false);
  });

  it("hydrates missing desktop defaults without touching standard web mode", () => {
    const webInput = { DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:5432/dossier" };
    expect(applyDesktopEnvDefaults(webInput)).toBe(webInput);

    const hydrated = applyDesktopEnvDefaults({
      DOSSIER_DESKTOP: "1",
      DOSSIER_DATA_DIR: tempDir,
      DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:5432/dossier",
    });
    expect(hydrated.DOSSIER_SECRET?.length).toBeGreaterThanOrEqual(48);
    expect(hydrated.DOSSIER_PASSWORD).toBe(DESKTOP_LOCKED_PASSWORD_HASH);
    expect(hydrated.DOSSIER_DATA_DIR).toBe(tempDir);
  });

  it("accepts the launch token exactly once and rejects replays or mismatches", () => {
    const expected = "f".repeat(64);
    expect(consumeDesktopLaunchToken("wrong", expected)).toBe(false);
    expect(consumeDesktopLaunchToken("e".repeat(64), expected)).toBe(false);
    expect(consumeDesktopLaunchToken(null, expected)).toBe(false);
    expect(consumeDesktopLaunchToken(expected, expected)).toBe(true);
    // Replay must be rejected immediately.
    expect(consumeDesktopLaunchToken(expected, expected)).toBe(false);
  });
});
