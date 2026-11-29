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
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build as esbuild } from "esbuild";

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
writeFileSync(
  path.join(sidecarRoot, ".gitkeep"),
  "# Placeholder so Tauri resource bundling path `resources/sidecar` always exists.\n# Populated by `node scripts/prepare-desktop-sidecar.mjs`.\n",
);

// 1. Copy Next.js standalone server + static assets + public files.
console.log("[desktop:prepare] Copying Next.js standalone server...");
cpSync(standaloneDir, serverOut, { recursive: true });
// Never ship a developer's local .env files or recursive src-tauri copies in desktop bundles.
for (const unwanted of [".env", ".env.local", ".env.development", ".env.production", "src-tauri"]) {
  rmSync(path.join(serverOut, unwanted), { recursive: true, force: true });
}
if (existsSync(staticDir)) {
  cpSync(staticDir, path.join(serverOut, ".next", "static"), { recursive: true });
}
if (existsSync(publicDir)) {
  cpSync(publicDir, path.join(serverOut, "public"), { recursive: true });
}

// 2. Stage Prisma CLI, schema, migrations, and seed.mjs (mirrors Dockerfile E12-1/E12-3).
// Installing prisma + dotenv into tools/ ensures @prisma/config, @prisma/engines,
// and the OS-matching schema-engine binary are all bundled for offline `migrate deploy`.
console.log("[desktop:prepare] Installing self-contained Prisma CLI tools...");
const readPkgVersion = (pkgName) =>
  JSON.parse(readFileSync(path.join(repoRoot, "node_modules", pkgName, "package.json"), "utf8")).version;
const rootPkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
const overrides = Object.fromEntries(
  Object.entries(rootPkg.resolutions ?? {}).map(([from, to]) => [from.split("@npm:")[0], to]),
);

writeFileSync(
  path.join(toolsOut, "package.json"),
  JSON.stringify(
    {
      private: true,
      dependencies: {
        prisma: readPkgVersion("prisma"),
        dotenv: readPkgVersion("dotenv"),
      },
      overrides,
    },
    null,
    2,
  ),
);

const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
execFileSync(npmBin, ["install", "--omit=dev", "--no-audit", "--no-fund"], {
  cwd: toolsOut,
  stdio: "inherit",
  shell: process.platform === "win32",
});

console.log("[desktop:prepare] Copying Prisma schema, migrations, and config...");
cpSync(path.join(repoRoot, "prisma"), path.join(toolsOut, "prisma"), { recursive: true });
copyFileSync(path.join(repoRoot, "prisma7.config.ts"), path.join(toolsOut, "prisma7.config.ts"));

// Bundle prisma/seed.ts into a single ESM file via esbuild JS API (cross-platform, no shell quoting issues).
console.log("[desktop:prepare] Bundling prisma/seed.ts -> tools/seed.mjs...");
await esbuild({
  entryPoints: [path.join(repoRoot, "prisma", "seed.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  external: ["pg-native"],
  outfile: path.join(toolsOut, "seed.mjs"),
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
});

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
      prismaVersion: readPkgVersion("prisma"),
    },
    null,
    2,
  ),
);

console.log(`[desktop:prepare] Sidecar staged cleanly at ${sidecarRoot}`);
