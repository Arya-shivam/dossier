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
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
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

/**
 * Replaces every symlink or Windows directory junction in `dir` with a real copy
 * of its target. Node's `cpSync(..., { dereference: true })` leaves Windows
 * directory symlinks/junctions un-dereferenced, and Tauri's resource bundler
 * drops symlinks (plus Next.js Turbopack's `.next/node_modules/*` links point to
 * absolute builder paths that do not exist on end-user machines).
 */
function materializeSymlinks(dir) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) {
      const target = realpathSync(full);
      // Remove ONLY the symlink/junction reparse point — never touch the target.
      try {
        unlinkSync(full);
      } catch {
        rmdirSync(full);
      }
      cpSync(target, full, { recursive: true });
      if (lstatSync(full).isDirectory()) {
        materializeSymlinks(full);
      }
    } else if (st.isDirectory()) {
      materializeSymlinks(full);
    }
  }
}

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
console.log("[desktop:prepare] Materializing Next.js standalone symlinks...");
materializeSymlinks(serverOut);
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

// 2. Stage Prisma CLI, schema, migrations, seed.mjs, and bundled Field Theory CLI.
// Installing prisma + dotenv + fieldtheory into tools/ ensures @prisma/config, @prisma/engines,
// the OS-matching schema-engine binary, and Field Theory's pure-JS/WASM X bookmarks CLI all ship
// inside the desktop installer with zero manual `npm i -g` required.
const FIELDTHEORY_VERSION = "1.3.22";
console.log("[desktop:prepare] Installing self-contained Prisma CLI + Field Theory CLI tools...");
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
        fieldtheory: FIELDTHEORY_VERSION,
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

const bundledFieldTheoryBin = path.join(toolsOut, "node_modules", "fieldtheory", "bin", "ft.mjs");
if (!existsSync(bundledFieldTheoryBin)) {
  console.error(`[desktop:prepare] Expected bundled Field Theory CLI at ${bundledFieldTheoryBin}, but it was not found.`);
  process.exit(1);
}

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
      fieldTheoryVersion: FIELDTHEORY_VERSION,
    },
    null,
    2,
  ),
);

// Verify zero symlinks remain in the staged server tree (Tauri's bundler drops symlinks).
function findSymlinks(dir, found = []) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) {
      found.push(full);
    } else if (st.isDirectory()) {
      findSymlinks(full, found);
    }
  }
  return found;
}

const lingeringSymlinks = findSymlinks(serverOut);
if (lingeringSymlinks.length > 0) {
  console.error("[desktop:prepare] Found un-dereferenced symlinks in staged server:");
  for (const link of lingeringSymlinks) console.error(`  - ${link}`);
  process.exit(1);
}

console.log(`[desktop:prepare] Sidecar staged cleanly at ${sidecarRoot}`);
