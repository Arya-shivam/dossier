#!/usr/bin/env node
/**
 * Assembles the self-contained Next.js + Prisma + Node.js runtime bundle inside
 * `src-tauri/resources/sidecar/` prior to `tauri dev` or `tauri build`
 * (see docs/desktop-spec/02-LLD.md §4).
 *
 * Prerequisites:
 *   1. `npx prisma generate`
 *   2. `npm run build` (produces `.next/standalone` and `.next/static`)
 */

import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const standaloneDir = path.join(repoRoot, ".next", "standalone");
const staticDir = path.join(repoRoot, ".next", "static");
const publicDir = path.join(repoRoot, "public");
const sidecarRoot = path.join(repoRoot, "src-tauri", "resources", "sidecar");
const serverOut = path.join(sidecarRoot, "server");
const toolsOut = path.join(sidecarRoot, "tools");
const binOut = path.join(sidecarRoot, "bin");

if (!existsSync(path.join(standaloneDir, "server.js"))) {
  console.error("Error: .next/standalone/server.js not found. Run `npm run build` first.");
  process.exit(1);
}

console.log("[desktop:prepare] Cleaning previous sidecar staging directory...");
rmSync(sidecarRoot, { recursive: true, force: true });
mkdirSync(serverOut, { recursive: true });
mkdirSync(toolsOut, { recursive: true });
mkdirSync(binOut, { recursive: true });

// 1. Copy Next.js standalone server + static assets + public files.
console.log("[desktop:prepare] Copying Next.js standalone server...");
cpSync(standaloneDir, serverOut, { recursive: true });
if (existsSync(staticDir)) {
  cpSync(staticDir, path.join(serverOut, ".next", "static"), { recursive: true });
}
if (existsSync(publicDir)) {
  cpSync(publicDir, path.join(serverOut, "public"), { recursive: true });
}

// 2. Copy Prisma schema, migrations, and prisma7.config.ts for `migrate deploy`.
console.log("[desktop:prepare] Staging Prisma migrations & seed bundle...");
cpSync(path.join(repoRoot, "prisma"), path.join(toolsOut, "prisma"), { recursive: true });
copyFileSync(path.join(repoRoot, "prisma7.config.ts"), path.join(toolsOut, "prisma7.config.ts"));

// Copy prisma + dotenv CLI runtime from node_modules if present so migrate deploy works offline.
const prismaPkgSrc = path.join(repoRoot, "node_modules", "prisma");
const dotenvPkgSrc = path.join(repoRoot, "node_modules", "dotenv");
if (existsSync(prismaPkgSrc)) {
  cpSync(prismaPkgSrc, path.join(toolsOut, "node_modules", "prisma"), { recursive: true });
}
if (existsSync(dotenvPkgSrc)) {
  cpSync(dotenvPkgSrc, path.join(toolsOut, "node_modules", "dotenv"), { recursive: true });
}

// Bundle prisma/seed.ts into a single ESM file (matching Dockerfile E12-3).
const esbuildBin = path.join(
  repoRoot,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "esbuild.cmd" : "esbuild",
);
if (existsSync(esbuildBin)) {
  execFileSync(
    esbuildBin,
    [
      path.join(repoRoot, "prisma", "seed.ts"),
      "--bundle",
      "--platform=node",
      "--format=esm",
      "--target=node24",
      "--external:pg-native",
      `--outfile=${path.join(toolsOut, "seed.mjs")}`,
      '--banner:js=import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
    ],
    { cwd: repoRoot, stdio: "inherit", shell: process.platform === "win32" },
  );
} else {
  console.warn("[desktop:prepare] Warning: esbuild not found; skipping seed.mjs bundle.");
}

// 3. Bundle the matching portable Node.js binary so end users never need Node installed.
const nodeName = process.platform === "win32" ? "node.exe" : "node";
const nodeDest = path.join(binOut, nodeName);
console.log(`[desktop:prepare] Bundling Node runtime from ${process.execPath}...`);
copyFileSync(process.execPath, nodeDest);

// Write a small manifest for troubleshooting.
writeFileSync(
  path.join(sidecarRoot, "manifest.json"),
  JSON.stringify(
    {
      preparedAt: new Date().toISOString(),
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    null,
    2,
  ),
);

console.log(`[desktop:prepare] Sidecar staged cleanly at ${sidecarRoot}`);
