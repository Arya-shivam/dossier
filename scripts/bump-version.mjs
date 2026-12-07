#!/usr/bin/env node
/**
 * Atomically bumps Almanac's version across all 3 release manifests:
 *   1. package.json
 *   2. src-tauri/tauri.conf.json
 *   3. src-tauri/Cargo.toml
 *
 * Usage:
 *   npm run desktop:version -- 1.9.3
 */

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const rawArg = process.argv[2]?.trim();
if (!rawArg) {
  console.error("Usage: npm run desktop:version -- <semver>  (e.g. 1.9.3)");
  process.exit(1);
}

const nextVersion = rawArg.replace(/^v/i, "");
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(nextVersion)) {
  console.error(`Invalid semver version: "${rawArg}". Expected format like 1.9.3.`);
  process.exit(1);
}

// 1. package.json
const pkgPath = path.join(repoRoot, "package.json");
const pkgRaw = readFileSync(pkgPath, "utf8");
const pkgNext = pkgRaw.replace(
  /("version"\s*:\s*")[^"]+(")/,
  `$1${nextVersion}$2`,
);
writeFileSync(pkgPath, pkgNext, "utf8");

// 2. src-tauri/tauri.conf.json
const tauriConfPath = path.join(repoRoot, "src-tauri", "tauri.conf.json");
const tauriConfRaw = readFileSync(tauriConfPath, "utf8");
const tauriConfNext = tauriConfRaw.replace(
  /("version"\s*:\s*")[^"]+(")/,
  `$1${nextVersion}$2`,
);
writeFileSync(tauriConfPath, tauriConfNext, "utf8");

// 3. src-tauri/Cargo.toml (replace only the [package] version line)
const cargoTomlPath = path.join(repoRoot, "src-tauri", "Cargo.toml");
const cargoTomlRaw = readFileSync(cargoTomlPath, "utf8");
const cargoTomlNext = cargoTomlRaw.replace(
  /^(\s*version\s*=\s*")[^"]+(")/m,
  `$1${nextVersion}$2`,
);
writeFileSync(cargoTomlPath, cargoTomlNext, "utf8");

console.log(`Updated version to ${nextVersion} in:`);
console.log("  - package.json");
console.log("  - src-tauri/tauri.conf.json");
console.log("  - src-tauri/Cargo.toml");
console.log("");
console.log("Next steps to ship an in-app update to installed Almanac apps:");
console.log(`  git add package.json src-tauri/tauri.conf.json src-tauri/Cargo.toml`);
console.log(`  git commit -m "chore: release v${nextVersion}"`);
console.log(`  git tag v${nextVersion}`);
console.log(`  git push personal HEAD v${nextVersion}`);
