import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  extractChromeProfileDirectory,
  formatFieldTheoryCliError,
  parseFieldTheoryLine,
  resolveFieldTheoryCliCommand,
  selectBookmarksForSync,
} from "./sync";

describe("Field Theory CLI resolution & JSONL parsing", () => {
  it("prefers bundled desktop DOSSIER_FIELDTHEORY_CLI executed via bundled Node with non-interactive flags", () => {
    const cliPath = "C:\\Program Files\\Dossier\\sidecar\\tools\\node_modules\\fieldtheory\\bin\\ft.mjs";
    const resolved = resolveFieldTheoryCliCommand({
      cliEnvPath: cliPath,
      execPath: "C:\\Program Files\\Dossier\\sidecar\\bin\\node.exe",
      cwd: "C:\\Program Files\\Dossier\\sidecar\\server",
      platform: "win32",
      fileExists: (p) => p === cliPath,
    });

    expect(resolved).toEqual({
      source: "bundled",
      command: "C:\\Program Files\\Dossier\\sidecar\\bin\\node.exe",
      args: [cliPath, "sync", "--no-media", "--yes", "--max-minutes", "3"],
    });
  });

  it("appends --cookies when X session cookies are provided (skipping Chrome extraction)", () => {
    const cliPath = "C:\\Program Files\\Almanac\\sidecar\\tools\\node_modules\\fieldtheory\\bin\\ft.mjs";
    const resolved = resolveFieldTheoryCliCommand({
      cliEnvPath: cliPath,
      execPath: "C:\\Program Files\\Almanac\\sidecar\\bin\\node.exe",
      platform: "win32",
      fileExists: (p) => p === cliPath,
      chromeProfileDirectory: "Profile 2",
      cookies: { ct0: "csrf_123", authToken: "auth_456" },
    });

    expect(resolved.args).toEqual([
      cliPath,
      "sync",
      "--no-media",
      "--yes",
      "--max-minutes",
      "3",
      "--cookies",
      "csrf_123",
      "auth_456",
    ]);
  });

  it("forwards --chrome-profile-directory for non-Default profiles when cookies aren't configured", () => {
    const cliPath = "C:\\Program Files\\Almanac\\sidecar\\tools\\node_modules\\fieldtheory\\bin\\ft.mjs";
    const resolved = resolveFieldTheoryCliCommand({
      cliEnvPath: cliPath,
      execPath: "C:\\Program Files\\Almanac\\sidecar\\bin\\node.exe",
      platform: "win32",
      fileExists: (p) => p === cliPath,
      chromeProfileDirectory: "Profile 1",
    });

    expect(resolved.args).toEqual([
      cliPath,
      "sync",
      "--no-media",
      "--yes",
      "--max-minutes",
      "3",
      "--chrome-profile-directory",
      "Profile 1",
    ]);
  });

  it("discovers sibling sidecar tools/node_modules/fieldtheory/bin/ft.mjs even if env var is omitted", () => {
    const serverCwd = path.resolve("/opt/dossier/sidecar/server");
    const expectedSibling = path.resolve(serverCwd, "..", "tools", "node_modules", "fieldtheory", "bin", "ft.mjs");
    const resolved = resolveFieldTheoryCliCommand({
      cliEnvPath: undefined,
      execPath: "/opt/dossier/sidecar/bin/node",
      cwd: serverCwd,
      platform: "darwin",
      fileExists: (p) => p === expectedSibling,
    });

    expect(resolved.source).toBe("bundled");
    expect(resolved.command).toBe("/opt/dossier/sidecar/bin/node");
    expect(resolved.args[0]).toBe(expectedSibling);
  });

  it("falls back to system PATH ft binary for Docker / self-hosted installs", () => {
    const win = resolveFieldTheoryCliCommand({
      cliEnvPath: undefined,
      cwd: "/app",
      platform: "win32",
      fileExists: () => false,
    });
    const linux = resolveFieldTheoryCliCommand({
      cliEnvPath: undefined,
      cwd: "/app",
      platform: "linux",
      fileExists: () => false,
    });

    expect(win).toEqual({
      source: "path",
      command: "ft.cmd",
      args: ["sync", "--no-media", "--yes", "--max-minutes", "3"],
    });
    expect(linux).toEqual({
      source: "path",
      command: "ft",
      args: ["sync", "--no-media", "--yes", "--max-minutes", "3"],
    });
  });

  it("parses Field Theory GraphQL JSONL lines where bookmarkedAt is null and postedAt holds the timestamp", () => {
    const parsed = parseFieldTheoryLine(
      JSON.stringify({
        id: "2050292994012803106",
        tweetId: "2050292994012803106",
        authorHandle: "dev_user",
        authorName: "Dev User",
        text: "Check out this great systems guide!",
        bookmarkedAt: null,
        postedAt: "Fri May 01 19:15:17 +0000 2026",
        syncedAt: "2026-05-03T11:11:24.410Z",
      }),
    );

    expect(parsed).toMatchObject({
      tweetId: "2050292994012803106",
      authorHandle: "@dev_user",
      authorName: "Dev User",
      url: "https://x.com/dev_user/status/2050292994012803106",
      text: "Check out this great systems guide!",
    });
    expect(parsed?.bookmarkedAt?.toISOString()).toBe("2026-05-01T19:15:17.000Z");
  });

  it("selects the newest 250 bookmarks even when JSONL is ordered newest-first", () => {
    const items = Array.from({ length: 300 }, (_, i) => ({
      tweetId: String(2000 - i),
      authorHandle: "@a",
      authorName: "A",
      url: `https://x.com/a/status/${2000 - i}`,
      text: `Tweet ${i}`,
      bookmarkedAt: new Date(Date.UTC(2026, 4, 1) - i * 3_600_000),
    }));

    const selected = selectBookmarksForSync(items, {
      isExplicit: false,
      hasUpperBound: false,
      since: new Date(0),
      until: new Date(),
    });

    expect(selected).toHaveLength(250);
    expect(selected[0]?.tweetId).toBe("2000");
    expect(selected[249]?.tweetId).toBe("1751");
  });

  it("extracts Chrome profile folder names from configured History paths", () => {
    expect(extractChromeProfileDirectory("C:\\Users\\aryas\\AppData\\Local\\Google\\Chrome\\User Data\\Profile 1\\History")).toBe("Profile 1");
    expect(extractChromeProfileDirectory("/Users/dev/Library/Application Support/Google/Chrome/Default/History")).toBe("Default");
    expect(extractChromeProfileDirectory("")).toBeNull();
  });

  it("formats Windows Chrome EBUSY lock errors cleanly and never leaks --cookies tokens", () => {
    const ebusy = formatFieldTheoryCliError({
      stderr: "Error: EBUSY: resource busy or locked, copyfile '...\\Network\\Cookies'",
    });
    expect(ebusy).toContain("Chrome is open and locking its Cookies database");

    const redacted = formatFieldTheoryCliError({
      stderr: "",
      message: "Command failed: node ft.mjs sync --cookies secret_ct0_val secret_auth_val\nError: 401 Unauthorized",
    });
    expect(redacted).not.toContain("secret_ct0_val");
    expect(redacted).not.toContain("secret_auth_val");
    expect(redacted).toContain("session expired");
  });
});
