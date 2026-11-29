# 02 — Low-Level Design (LLD): Dossier Desktop (Option C)

> **Audience:** Engineers implementing, debugging, or extending Dossier Desktop.
> **Scope:** Exact file layout, module interfaces, state machines, HTTP/IPC contracts, environment variables, Rust supervisor breakdown, packaging scripts, and CI/CD workflow.

---

## 1. Repository & Module Layout

```text
dossier/
├── docs/desktop-spec/
│   ├── README.md                          # Spec index & executive summary
│   ├── 01-HLD.md                          # High-level architecture
│   ├── 02-LLD.md                          # This document (low-level specs)
│   └── 03-ADRs.md                         # Architecture Decision Records
│
├── src/                                   # Existing Next.js 16 TypeScript app (unchanged core)
│   ├── lib/
│   │   ├── desktop-bootstrap.ts           # [NEW] Desktop data dir, auto-secret, launch token verification
│   │   ├── desktop-bootstrap.test.ts      # [NEW] Unit tests for desktop bootstrap
│   │   ├── env.ts                         # [MOD] Support DOSSIER_DESKTOP=1 + PDF browser overrides
│   │   ├── env.test.ts                    # [MOD] Coverage for desktop mode & web mode invariants
│   │   └── pdf/
│   │       ├── render.ts                  # [MOD] System Edge/Chrome channel fallback
│   │       └── render.test.ts             # [MOD] Tests for channel/executable fallback
│   ├── app/api/desktop/session/
│   │   └── route.ts                       # [NEW] One-time launch token -> HttpOnly JWE cookie
│   └── proxy.ts                           # [MOD] Allow /api/desktop/session through auth gate
│
├── scripts/
│   └── prepare-desktop-sidecar.mjs        # [NEW] Assembles standalone server, Prisma tools, & Node runtime
│
├── src-tauri/                             # [NEW] Minimal, self-contained Tauri v2 Rust shell
│   ├── Cargo.toml                         # Rust dependencies (tauri v2, tray, single-instance, opener, postgresql_embedded)
│   ├── build.rs                           # Standard tauri_build::build()
│   ├── tauri.conf.json                    # Window config, bundle targets, resources, CSP/security
│   ├── capabilities/
│   │   └── default.json                   # Least-privilege Tauri v2 ACL capabilities
│   ├── icons/                             # App icons (.ico, .icns, .png)
│   ├── splash/
│   │   └── index.html                     # Lightweight native boot splash shown while DB+Next start
│   └── src/
│       ├── main.rs                        # Windows subsystem entry point -> dossier_desktop_lib::run()
│       ├── lib.rs                         # App bootstrap, single-instance, lifecycle orchestration, clean exit
│       ├── config.rs                      # AppData path resolution, config.json, port selection, launch token gen
│       ├── db.rs                          # Embedded PostgreSQL start/create-db/stop + external DB escape hatch
│       ├── sidecar.rs                     # Migration runner, Node.js Next.js sidecar spawn, /api/health polling
│       └── tray.rs                        # System tray icon, menu ("Open Dossier", "Quit"), hide-on-close
│
└── .github/workflows/
    └── desktop-release.yml                # [NEW] Automated Windows (.exe/.msi) & macOS (.dmg) release pipeline
```

---

## 2. TypeScript Layer — Low-Level Contracts

### 2.1 `src/lib/desktop-bootstrap.ts`

Responsible for bridging desktop runtime defaults into `src/lib/env.ts` without modifying standard Docker/web deployments.

#### Exported API

```ts
/** Default TCP port preferred by Dossier Desktop (falls back if busy). */
export const DESKTOP_DEFAULT_PORT = 34821;

/** Returns true strictly when DOSSIER_DESKTOP === "1" or "true". */
export function isDesktopMode(source?: Record<string, string | undefined>): boolean;

/** Resolves the OS-native user data directory for Dossier. */
export function defaultDesktopDataDir(
  platform?: NodeJS.Platform,
  envVars?: Record<string, string | undefined>,
  homeDir?: string,
): string;

/**
 * Ensures <dataDir>/desktop-secret exists (creating a 48-byte random base64url
 * string with 0600 perms if missing) and returns it.
 */
export function ensureDesktopSecret(dataDir: string): string;

/**
 * Deterministic, unmatchable argon2id-formatted sentinel hash used ONLY when
 * DOSSIER_DESKTOP=1 and no explicit DOSSIER_PASSWORD was configured.
 * Allows session passwordFingerprint() to remain stable across restarts while
 * ensuring no plaintext password can ever authenticate via /login.
 */
export const DESKTOP_LOCKED_PASSWORD_HASH: string;

/**
 * Hydrates missing desktop-only env defaults (DOSSIER_DATA_DIR, DOSSIER_SECRET,
 * DOSSIER_PASSWORD) into a mutable env copy BEFORE Zod validation in parseEnv().
 * No-op when DOSSIER_DESKTOP is not enabled.
 */
export function applyDesktopEnvDefaults(
  source: Record<string, string | undefined>,
): Record<string, string | undefined>;

/**
 * Verifies and consumes the single-use DOSSIER_DESKTOP_LAUNCH_TOKEN using
 * constant-time comparison (crypto.timingSafeEqual). Returns true at most once
 * per process unless re-armed by a test helper.
 */
export function consumeDesktopLaunchToken(
  candidate: string | null | undefined,
  expected?: string,
): boolean;
```

#### OS Data Directory Resolution Rules
- **Windows (`win32`):** `path.join(envVars.APPDATA ?? path.join(homeDir, "AppData", "Roaming"), "me.aien.dossier")`
- **macOS (`darwin`):** `path.join(homeDir, "Library", "Application Support", "me.aien.dossier")`
- **Linux (`linux` / other):** `path.join(envVars.XDG_DATA_HOME ?? path.join(homeDir, ".local", "share"), "me.aien.dossier")`

---

### 2.2 `src/lib/env.ts` Extensions

Four optional environment variables are added to the Zod schema:

| Variable | Type / Validation | Default | Purpose |
| --- | --- | --- | --- |
| `DOSSIER_DESKTOP` | `"1" \| "true" \| "0" \| "false"` (normalized to boolean) | `false` | Enables desktop bootstrap defaults & launch-token handshake. |
| `DOSSIER_DESKTOP_LAUNCH_TOKEN` | `string` (min 32 chars when set) | `undefined` | Single-use 256-bit hex nonce passed by Tauri for zero-click auth. |
| `DOSSIER_CHROME_EXECUTABLE` | `string` (trimmed file path) | `undefined` | Explicit path to Chrome/Edge/Chromium binary for PDF rendering. |
| `DOSSIER_PDF_CHANNEL` | `"msedge" \| "chrome" \| "chromium"` | `undefined` | Explicit Playwright browser channel preference for PDF rendering. |

**Backward-Compatibility Invariant:**
- When `DOSSIER_DESKTOP` is unset/false, `applyDesktopEnvDefaults()` returns `source` untouched.
- Therefore, `parseEnv({})` STILL throws `EnvError` naming all 3 missing required variables (`DOSSIER_PASSWORD`, `DOSSIER_SECRET`, `DATABASE_URL`) and `DOSSIER_DATA_DIR` still defaults to `path.resolve("/data")`.
- All existing assertions in `src/lib/env.test.ts` remain 100% intact.

---

### 2.3 Launch-Token Session Handshake (`src/app/api/desktop/session/route.ts`)

#### Route Contract
- **Endpoint:** `GET /api/desktop/session?token=<64-hex-char-nonce>`
- **Proxy Rule (`src/proxy.ts`):** Path `/api/desktop/session` is allowed past the cookie check ONLY so it can perform its own launch-token verification.
- **Behavior:**
  1. If `!env.DOSSIER_DESKTOP` → return `404 Not Found` (`{ error: "Not found" }`) so web deployments never expose this route.
  2. Read `token` from `request.nextUrl.searchParams.get("token")`.
  3. Call `consumeDesktopLaunchToken(token, env.DOSSIER_DESKTOP_LAUNCH_TOKEN)`:
     - Uses `Buffer.from(candidate)` and `Buffer.from(expected)` length check + `crypto.timingSafeEqual`.
     - Marks the token as consumed in a module-level `globalThis` flag (survives Next.js dev HMR).
     - If invalid or already consumed → return `403 Forbidden` with `Cache-Control: no-store`.
  4. On success:
     - Calls `startSession({ persistent: true })` (issues standard encrypted A256GCM JWE `dossier_session` cookie valid for 30 days, `HttpOnly`, `SameSite=Lax`).
     - Returns `302 Found` redirect to `/` with `Cache-Control: no-store`.

#### Why This Design Is Attack-Resistant
- **No unauthenticated backdoor:** Even on `127.0.0.1`, every route and Server Action still checks `dossier_session`.
- **No replay:** Even if the URL appeared in WebView history, the token is immediately invalidated after the first redirect.
- **Seamless reload / restart:** After the first handshake, the WebView stores the 30-day persistent `dossier_session` cookie (and if cookies are cleared, the next app launch supplies a fresh launch token).

---

### 2.4 PDF Browser Fallback (`src/lib/pdf/render.ts`)

#### Candidate Resolution Order (`resolveLaunchCandidates()`)

```ts
export type BrowserLaunchTarget =
  | { label: string; options: { args: string[]; executablePath?: string; channel?: string } };
```

| Priority | Condition | Launch Options Passed to `chromium.launch(...)` |
| --- | --- | --- |
| 1 | `DOSSIER_CHROME_EXECUTABLE` is set | `{ args, executablePath }` (single explicit target — fails loudly if broken) |
| 2 | `DOSSIER_PDF_CHANNEL` is set | `{ args, channel }` (single explicit channel) |
| 3a | `DOSSIER_DESKTOP=1` on Windows (`win32`) | Try in order: `channel: "msedge"` → `channel: "chrome"` → bundled Playwright Chromium |
| 3b | `DOSSIER_DESKTOP=1` on macOS/Linux | Try in order: `channel: "chrome"` → `channel: "msedge"` → bundled Playwright Chromium |
| 4 | Standard Web / Docker (`DOSSIER_DESKTOP` unset) | Try bundled Playwright Chromium first → fallback `msedge` → `chrome` |

#### Failure Diagnostics
If every candidate fails to launch, `render.ts` throws a clear, user-actionable error listing all attempted candidates and explaining how to fix it (install Microsoft Edge / Google Chrome, or set `DOSSIER_CHROME_EXECUTABLE`).

---

## 3. Rust Tauri v2 Layer (`src-tauri/`) — Low-Level Contracts

The Rust shell is strictly a **native OS supervisor** — zero business logic, zero SQL queries against Dossier tables, zero UI state.

### 3.1 Boot & Shutdown State Machine

```mermaid
stateDiagram-v2
    [*] --> SingleInstanceCheck
    SingleInstanceCheck --> FocusExistingAndExit: Second instance detected
    SingleInstanceCheck --> LoadConfig: Primary instance

    LoadConfig --> ShowSplash: Create AppData dir & launch token
    ShowSplash --> StartEmbeddedPG: No custom DATABASE_URL
    ShowSplash --> RunMigrations: Custom DATABASE_URL in config.json

    StartEmbeddedPG --> EnsureDatabase: pg_isready OK
    StartEmbeddedPG --> ShowFatalError: PG failed to start
    EnsureDatabase --> RunMigrations: DB "dossier" ready

    RunMigrations --> SpawnSidecar: prisma migrate deploy + seed.mjs OK
    RunMigrations --> ShowFatalError: Migration failed

    SpawnSidecar --> PollHealth: Node sidecar spawned
    PollHealth --> PollHealth: Non-200 / ECONNREFUSED (retry 200ms, max 30s)
    PollHealth --> NavigateApp: GET /api/health == 200
    PollHealth --> ShowFatalError: Timeout (30s) or sidecar crashed

    NavigateApp --> Running: WebView loads /api/desktop/session?token=...
    Running --> HiddenInTray: User clicks Window [X]
    HiddenInTray --> Running: Tray "Open Dossier" or 2nd launch
    Running --> ShuttingDown: Tray "Quit Dossier"
    HiddenInTray --> ShuttingDown: Tray "Quit Dossier"

    ShuttingDown --> StopSidecar
    StopSidecar --> StopEmbeddedPG: Sidecar exited
    StopEmbeddedPG --> [*]: WAL flushed (exit 0)
```

### 3.2 Module Responsibilities (`src-tauri/src/`)

| File | Key Types & Functions | Responsibility |
| --- | --- | --- |
| `main.rs` | `fn main()` | Windows `#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]` attribute (suppresses console window on release) and delegates to `dossier_desktop_lib::run()`. |
| `config.rs` | `DesktopConfig`, `RuntimePaths`, `load_config()`, `pick_port()`, `generate_launch_token()` | Resolves Tauri `app_data_dir()`, parses optional `config.json`, chooses preferred port `34821` (or OS ephemeral port if bound), generates 32-byte cryptographically random hex `launch_token`. |
| `db.rs` | `ManagedDatabase`, `start_or_connect()`, `stop()` | If `config.database_url` is set, returns external URL. Otherwise configures `postgresql_embedded::PostgreSQL` with `data_dir = <AppData>/pgdata`, `installation_dir = <AppData>/pg-bin`, `host = "127.0.0.1"`, ephemeral port, starts Postgres, creates DB `dossier` if absent, and guarantees `postgresql.stop()` on shutdown. |
| `sidecar.rs` | `ManagedSidecar`, `run_migrations()`, `spawn_server()`, `wait_for_health()`, `stop()` | Resolves bundled `resources/sidecar` (release) or repo root (dev), runs `prisma migrate deploy` + `seed.mjs`, spawns `node server.js` with `HOSTNAME=127.0.0.1`, `PORT`, `DOSSIER_DESKTOP=1`, `DOSSIER_DATA_DIR`, `DOSSIER_DESKTOP_LAUNCH_TOKEN`, `DATABASE_URL`, polls `GET /api/health` with 200ms backoff up to 30s, and kills the child process cleanly on exit. |
| `tray.rs` | `setup_tray()`, `show_main_window()` | Registers OS system tray icon with menu items: `Open Dossier`, separator, `Open Data Folder`, separator, `Quit Dossier`. Intercepts `WindowEvent::CloseRequested` to `window.hide()` instead of terminating background schedulers. |
| `lib.rs` | `AppState`, `run()` | Wires `tauri-plugin-single-instance`, `tauri-plugin-opener`, `tauri-plugin-log`, navigation interceptor (opens non-loopback `http(s)://` URLs like Google OAuth & job postings in system browser), spawns async boot task, and executes ordered teardown (`sidecar.stop()` → `db.stop()`) on Quit. |

### 3.3 External Navigation Interception (`on_navigation`)

Inside `lib.rs`, the WebView navigation handler enforces strict origin isolation:
- Allowed inside WebView:
  - `tauri://localhost/...` and `http://tauri.localhost/...` (splash screen assets)
  - `http://127.0.0.1:<app_port>/...` and `http://localhost:<app_port>/...` (Dossier app)
- Intercepted & opened in the user's **System Browser** via `tauri_plugin_opener::open_url`:
  - Any external `https://` or `http://` URL (Google OAuth consent, GitHub OAuth, job posting links, documentation links).
  - Returns `false` to the WebView so Dossier stays on its current page.

### 3.4 Tauri v2 Capabilities (`src-tauri/capabilities/default.json`)

```json
{
  "$schema": "../gen/schemas/desktop-schema.json",
  "identifier": "default",
  "description": "Minimal capabilities for Dossier Desktop main window.",
  "windows": ["main"],
  "permissions": [
    "core:default",
    "core:window:allow-show",
    "core:window:allow-hide",
    "core:window:allow-set-focus",
    "opener:default"
  ]
}
```

Notice what is **intentionally absent**: no `fs:*`, no `shell:allow-execute`, no `http:*` frontend permissions. The frontend cannot execute arbitrary commands or read arbitrary user files through Tauri IPC.

---

## 4. Packaging & Bundling Specification (`scripts/prepare-desktop-sidecar.mjs`)

Before `tauri build` runs, `node scripts/prepare-desktop-sidecar.mjs` builds a self-contained runtime tree inside `src-tauri/resources/sidecar/`:

```text
src-tauri/resources/sidecar/
├── bin/
│   └── node(.exe)              # Portable Node.js 24 binary matching the target OS/arch
├── server/
│   ├── server.js               # From .next/standalone/
│   ├── package.json
│   ├── node_modules/           # Next.js traced minimal runtime deps + playwright-core
│   ├── .next/
│   │   ├── static/             # Copied from .next/static/
│   │   └── ...                 # Standalone server manifests & chunks
│   └── public/                 # Copied from public/
└── tools/
    ├── prisma7.config.ts       # Prisma 7 config pointing to bundled migrations
    ├── prisma/                 # schema.prisma + all 35 migrations/
    ├── seed.mjs                # esbuild single-file bundle of prisma/seed.ts
    └── node_modules/           # Minimal prisma CLI + dotenv for `migrate deploy`
```

### Build Command Flow

```text
1. npx prisma generate
2. npm run build                    # Produces .next/standalone + .next/static
3. node scripts/prepare-desktop-sidecar.mjs
                                    # Stages server/, tools/, and portable node binary
4. cargo tauri build                # Compiles Rust shell + bundles resources/sidecar -> .exe/.msi/.dmg
```

---

## 5. CI/CD Release Pipeline (`.github/workflows/desktop-release.yml`)

Triggered on `push` of git tags matching `v*` (or manual `workflow_dispatch`):

| Runner | Target Triple | Output Artifacts |
| --- | --- | --- |
| `windows-latest` | `x86_64-pc-windows-msvc` | `Dossier_<ver>_x64-setup.exe` (NSIS), `Dossier_<ver>_x64_en-US.msi` |
| `macos-latest` | `aarch64-apple-darwin` | `Dossier_<ver>_aarch64.dmg` |
| `macos-13` | `x86_64-apple-darwin` | `Dossier_<ver>_x64.dmg` |

Each job:
1. Checks out repo, sets up Node 24 + Rust stable + Yarn (via Corepack).
2. Runs `yarn install --immutable`, `npx prisma generate`, `yarn build`.
3. Runs `node scripts/prepare-desktop-sidecar.mjs` to stage `.next/standalone`, Prisma tools, and the runner's matching Node 24 binary.
4. Runs `tauri-apps/tauri-action@v0` to compile, bundle, and attach installers directly to the GitHub Release draft.

---

## 6. Verification & Test Plan

| Layer | Test Type | Verification Criteria |
| --- | --- | --- |
| `src/lib/desktop-bootstrap.ts` | Vitest unit tests | Data dir per OS; secret generation idempotency & `0600` perms; single-use launch token rejection on replay/tamper/wrong length. |
| `src/lib/env.ts` | Vitest unit tests | Strict web mode unchanged (`parseEnv({})` still fails); `DOSSIER_DESKTOP=1` hydrates secret/data dir/sentinel password; PDF env overrides validated. |
| `src/lib/pdf/render.ts` | Vitest unit tests | Explicit `DOSSIER_CHROME_EXECUTABLE` honored; desktop mode tries system `msedge`/`chrome` before bundled Chromium and falls back cleanly on launch error. |
| `src/proxy.ts` | Vitest unit tests | Existing auth/CSP/connector tests pass; `/api/desktop/session` bypasses cookie gate while `/api/desktop/other` stays 401. |
| `src-tauri/` | `cargo check` / `cargo test` | Rust shell compiles with zero errors on Windows MSVC toolchain; unit tests verify port allocation and token generation. |
| Full E2E Smoke (Release) | Manual / CI smoke | Install `.exe`/`.dmg` on clean VM without Docker or Node installed → launch → dashboard loads → create profile → export PDF → close to tray → quit cleanly → reopen and confirm data persisted. |
