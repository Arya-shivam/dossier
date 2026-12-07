#!/usr/bin/env node
/**
 * Builds the Almanac Desktop installer (`.exe` NSIS / `.msi` / `.dmg`) locally.
 *
 * Automatically loads `TAURI_SIGNING_PRIVATE_KEY` from `%USERPROFILE%/.tauri/almanac.key`
 * (or `$HOME/.tauri/almanac.key`) when present so local builds produce signed updater
 * artifacts (`*.sig`). If no signing key is present locally, gracefully disables
 * `createUpdaterArtifacts` for the local build instead of failing.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const env = { ...process.env };
const defaultKeyPath = path.join(os.homedir(), ".tauri", "almanac.key");

if (!env.TAURI_SIGNING_PRIVATE_KEY && existsSync(defaultKeyPath)) {
  env.TAURI_SIGNING_PRIVATE_KEY = readFileSync(defaultKeyPath, "utf8").trim();
  console.log(`[desktop:build] Loaded updater signing key from ${defaultKeyPath}`);
}

const extraArgs = process.argv.slice(2);
const tauriArgs = ["build", ...extraArgs];

if (!env.TAURI_SIGNING_PRIVATE_KEY) {
  console.warn(
    "[desktop:build] No TAURI_SIGNING_PRIVATE_KEY found — building installer without signed updater .sig artifacts.",
  );
  tauriArgs.push("--config", JSON.stringify({ bundle: { createUpdaterArtifacts: false } }));
}

// Prefer installed `cargo tauri`; fall back to `npx --yes @tauri-apps/cli@2`.
const cargoCheck = spawnSync("cargo", ["tauri", "--version"], { stdio: "ignore", shell: process.platform === "win32" });
const useCargo = cargoCheck.status === 0;

const cmd = useCargo ? "cargo" : process.platform === "win32" ? "npx.cmd" : "npx";
const args = useCargo ? ["tauri", ...tauriArgs] : ["--yes", "@tauri-apps/cli@2", ...tauriArgs];

console.log(`[desktop:build] Running: ${cmd} ${args.join(" ")}`);
const res = spawnSync(cmd, args, {
  cwd: repoRoot,
  env,
  stdio: "inherit",
  shell: process.platform === "win32",
});

process.exit(res.status ?? 1);
