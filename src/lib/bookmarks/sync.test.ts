import path from "node:path";

import { describe, expect, it } from "vitest";

import { parseFieldTheoryLine, resolveFieldTheoryCliCommand } from "./sync";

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

  it("parses a Field Theory JSONL line into a normalized XBookmark", () => {
    const parsed = parseFieldTheoryLine(
      JSON.stringify({
        tweet_id: "1234567890",
        author_handle: "dev_user",
        author_name: "Dev User",
        full_text: "Check out this great systems guide!",
        bookmarked_at: "2026-11-30T10:00:00Z",
      }),
    );

    expect(parsed).toMatchObject({
      tweetId: "1234567890",
      authorHandle: "@dev_user",
      authorName: "Dev User",
      url: "https://x.com/dev_user/status/1234567890",
      text: "Check out this great systems guide!",
    });
  });
});
