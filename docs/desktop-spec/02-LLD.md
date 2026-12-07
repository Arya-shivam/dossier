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
     - Preserves the validated loopback `Host` header (`127.0.0.1:<port>` or `localhost:<port>`) when constructing the `302 Found` redirect to `/` with `Cache-Control: no-store`. **Why:** Next.js standalone rewrites `request.url` internally to `http://localhost:<port>/`; redirecting to `localhost` when the WebView requested `127.0.0.1` causes the browser to drop the host-scoped `dossier_session` cookie and bounce to `/login`.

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

### 2.5 Integration Sync & Desktop OAuth Contracts

#### Desktop External-Browser OAuth (`src/proxy.ts`, `/api/google/callback`, `/api/github/callback`)
- In desktop mode (`DOSSIER_DESKTOP=1`), both Google and GitHub consent flows open in the user's **system browser** (not WebView2/WKWebView), which does not share WebView's `dossier_session` cookie.
- `src/proxy.ts` exempts `/api/google/callback` and `/api/github/callback` strictly when `isDesktopMode()` is true.
- Each callback handler verifies its short-lived (10-minute) HS256 signed OAuth `state` JWT derived from `DOSSIER_SECRET` and, when invoked from an external desktop browser without a session cookie, renders a self-contained HTML confirmation page instructing the user to close the tab and return to Dossier Desktop.

#### Gmail Sync Resilience (`src/lib/google/account.ts`, `src/lib/google/sync.ts`, `src/lib/settings.ts`)
- **Hourly default polling:** `gmailInterval` defaults to `60` minutes (`settings.ts` & `startInboxSchedule()`), reducing background quota churn and laptop wakeups while still allowing users to adjust between 5 and 120 minutes or click **Check now**.
- **Error classification & exponential backoff with jitter (`googleFetch`):** Google APIs return HTTP `403` with `{ error: { errors: [{ reason: "userRateLimitExceeded" | "rateLimitExceeded" }] } }` (in addition to `429`) on burst quota limits. `googleFetch` parses Google's structured error reason, retries idempotent `GET` requests up to 3 times (`500ms`, `1000ms`, `2000ms` + `0..250ms` jitter, or `Retry-After`), never blind-retries `POST /messages/send` (preventing duplicate outgoing mail), and maps exhausted quota errors to `GoogleError("quota")` rather than misreporting them as permission (`scope`) errors.
- **Bounded initial backfill & light pacing (`runSyncForAccount`):** First sync pulls `newer_than:14d` capped at `INITIAL_SYNC_MAX = 60` messages (+ `SPAM_RESCUE_MAX = 20`), with `40ms` inter-request spacing on batches > 10 messages (~125 quota units/s, well under Gmail's 250 units/s per-user limit).
- **Safe incremental persistence (checkpointing):** If a fetch error occurs mid-batch, emails already fetched are still upserted into `EmailMessage` before rethrowing, while `historyId` is **not** advanced until the entire batch succeeds — guaranteeing zero lost emails and zero redundant re-fetches on retry.
- **Jev-first System 1 Email Classification (`src/lib/ai/jev-questions.ts`, `src/lib/ai/jev.ts`, `src/lib/google/sync.ts`):** When Jev (`TYPESAFE_API_KEY` / Settings) is configured, **Jev is the primary email classifier** running in parallel (`JEV_EMAIL_CONCURRENCY = 8`, ~100–250ms per email). A single `POST /v1/systemone` request sends 7 parallel questions over `{ email: { from, subject, body } }` (5 atomic Nouls + companion Noul `has_specific_reply_kind` + 5-option `reply_kind` Choice) and an explicit TypeScript truth table directly persists `useful`, `category` (`job_reply | cold_reply | important | finance | noise`), `kind` (`ReplyKind`), deterministic `summary` (`summarizeEmailForJev`), code-derived `suggestedStatus` (`SUGGESTED_STATUS[kind]`), `classifiedWith: "jev:<model>"`, and `handledAt` (for noise/acknowledgement/rejection). On each sync pass, Jev also backfills up to `JEV_UNCLASSIFIED_BACKFILL_MAX = 40` previously unclassified emails. Slow System 2 LLM deep reads (`readReply`, bounded at `MAX_DEEP_AI_READS = 15`) are only escalated for linked Application `INTERVIEW`/`QUESTION` replies (where free-form `confirmedAt` timestamps and `questions[]` extraction are needed) or when Jev is not configured. `rereadEmail` also falls back to `classifyEmailWithJev` when only Jev is configured.

#### GitHub Multi-Account Sync (`src/lib/github/sync.ts`)
- **Branch discovery:** Extracts feature branches from both `PushEvent` (`payload.ref` + `payload.head`) and `CreateEvent` (`payload.ref_type === "branch"`), plus directly fetches commits on open PRs authored by the account (`/repos/{repo}/pulls/{number}/commits`). **Why:** GitHub omits `payload.commits` on private/org `PushEvent`s, and `/repos/{repo}/branches` is sorted alphabetically rather than by recent activity.
- **Cross-account commit attribution:** Attributes commits matching any connected `GitHubAccount.username`, any `PushEvent.payload.head` SHA pushed by the account, or any local git author login/email learned from commits the account explicitly pushed or opened in PRs — handling developers who push with an office account (`@iamaryaHK`) using a personal `git config user.email` (`@Arya-shivam`) without ever attributing teammates' commits.

#### Chrome Learning History Profile Auto-Sync (`src/app/(app)/learning/learning-screen.tsx`)
- Selecting a different Chrome profile saves `chromeHistoryPath` and immediately invokes `syncLearningHistoryAction({})` so the digest reflects the newly chosen profile without requiring a separate manual sync click.

#### Bundled Field Theory CLI & Daily X Bookmarks Sync (`scripts/prepare-desktop-sidecar.mjs`, `src-tauri/src/sidecar.rs`, `src/lib/bookmarks/sync.ts`, `src/lib/daily-briefing/schedule.ts`)
- **Zero-install bundling:** `prepare-desktop-sidecar.mjs` installs pinned `fieldtheory@1.3.22` (MIT license, pure Node.js ESM + WASM `sql.js` — zero native C++ addons) into `src-tauri/resources/sidecar/tools/node_modules/fieldtheory/` alongside Prisma CLI and asserts `bin/ft.mjs` exists before staging finishes.
- **Direct Node execution without shell:** `sidecar.rs` passes `DOSSIER_FIELDTHEORY_CLI=<sidecar_root>/tools/node_modules/fieldtheory/bin/ft.mjs` into the Next.js sidecar env. `resolveFieldTheoryCliCommand()` prefers `DOSSIER_FIELDTHEORY_CLI` (or sibling `../tools/.../ft.mjs`) executed directly via Dossier's bundled `node(.exe)` (`process.execPath`) with `["sync", "--no-media", "--yes", "--max-minutes", "3"]`, falling back to `ft` on `PATH` only for Docker/self-hosted users.
- **Automatic once-a-day execution:** `startNightlyBriefingSchedule()` (started in `src/instrumentation.ts`) invokes `syncXBookmarks({ runCli: true })` once per calendar day at `nightlyCronHour` (default `00:00`) with automatic startup/15-minute morning catch-up if the laptop was asleep (`nightlyLastRunDay !== today`).
- **1-click native Connect X & Windows reliability (`src-tauri/src/x_auth.rs`, `src-tauri/src/control.rs`, `src/lib/desktop-x-auth.ts`, `src/app/api/desktop/x-auth/route.ts`, `src/components/connect-x-button.tsx`):** Because Windows Chrome 127+ holds an exclusive lock (`EBUSY`) on `Network\Cookies` while open and encrypts cookies with v20 App-Bound Encryption, clicking **Connect X** opens an isolated native Tauri WebView2 sign-in window to `https://x.com/i/flow/login`. Once X redirects off the login flow with both `ct0` and `auth_token` present, `XAuthManager` reads them natively via `WebviewWindow::cookies_for_url` (including `HttpOnly`), closes the window, and hands them once over the 256-bit-authenticated loopback bridge (`/x-auth/*`) to Next.js for AES-256-GCM encryption (`xCookieCt0Enc`, `xCookieAuthTokenEnc`, excluded from data exports) — raw cookies never reach the browser. Future syncs pass `ft sync --cookies <ct0> <auth_token>` (redacted from error output) and can silently refresh rotated cookies from WebView2's shared cookie jar via `GET /x-auth/cookies`. When cookies aren't saved, non-`Default` Chrome profiles are forwarded via `--chrome-profile-directory`. `parseFieldTheoryLine()` falls back to `postedAt`/`syncedAt` (since Field Theory GraphQL sets `bookmarkedAt: null`), `selectBookmarksForSync()` sorts newest-first before slicing, and CLI failures surface as `cliWarning` in sync toasts, `/bookmarks`, `DailyDigest.meta`, and `nightlyLastProblem`.

#### Cold Email Hiring Leads from X Bookmarks & In-App Direct Gmail Sender (`src/lib/outreach/bookmark-leads.ts`, `src/lib/google/send.ts`, `src/lib/daily-briefing/actions.ts`, `src/app/(app)/outreach/`)
- **Deterministic lead extraction (`extractHiringLeads`):** Scans recent `XBookmark` rows (up to 400) for posts that have hiring intent (`category === "job"` or hiring-signal keywords like `hiring`, `apply`, `send your resume`, `open role`) **and** at least one valid contact email address. Normalizes obfuscated addresses (`name [at] company [dot] com`, `name (at) company.io`), deduplicates case-insensitively, and filters placeholder/automated addresses (`example.com`, `no-reply@`, image extensions). Infers `company` (from `"at <Company>"` / `"join <Company>"` or custom email domain), `role`, `recipientName`, and `headline`, and joins each lead against `ColdEmail` rows by lowercased `toEmail` to show live outreach status (`DRAFT` / `SENT` / `REPLIED` / `ARCHIVED`).
- **In-app direct Gmail composer modal (`OutreachScreen`):** Clicking **Send email** on any hiring lead (or **Send email** on `/bookmarks`, which deep-links via `/outreach?to=&name=&company=&role=&context=`) opens an in-app Radix `Dialog` pre-filled with the lead's metadata, multi-email picker (when a post lists >1 email), source post preview, 1-click **Draft with AI from profile**, optional **Attach my Base Resume PDF**, and optional **Mark X bookmark as Done after sending**.
- **Direct send & Base Resume PDF attachment (`sendColdEmail`, `sendDirectColdEmailAction`):** Sends directly through the user's connected Gmail account (`gmail.send` scope, choosing the sender account in the modal). When `attachBaseResume` is enabled, renders `/print/base` server-side via `renderPdf("/print/base")` (reusing the desktop Chromium/Edge PDF pipeline) and attaches it as a MIME PDF attachment using `resolveFileName(settings.fileNamePattern, ...)`. `sendDirectColdEmailAction` persists or updates the `ColdEmail` draft *before* calling Gmail so a transient send error never loses the user's drafted message.

#### Desktop UI Decluttering (Preserving Monid Search & Application Tracking) (`src/lib/nav.ts`, `src/app/(app)/sidebar.tsx`, `src/app/(app)/layout.tsx`, `src/app/(app)/dashboard.tsx`, `src/app/(app)/settings/sections.ts`)
- **Removed from primary chrome:** `Startups` and `Agent` sidebar entries (plus `countAgentQueue()` layout query and `Settings → Job agent`), the top `+ New application` sidebar CTA and live Daily Hub header CTA, sidebar `RepositoryLink`, the `"Self-hosted"` subtitle (replaced with `"Daily hub & career tracker"`), and the `Sign out` button when `isDesktopMode()` is true.
- **Explicitly preserved:** The **Monid-based job search system** (`Find jobs` at `/jobs` and `Settings → Job search`) and **Applications** (`/applications`) stay first-class under the `Jobs` sidebar group, keeping end-to-end job discovery and application tracking intact alongside the Daily Hub (`Work (GitHub)`, `Learning & Vault`, `X Bookmarks`, `Cold email`, `Inbox`).

#### Gmail Sync Default Scope, Self-Healing Backfill & Inbox Noise Filtering (`src/lib/settings.ts`, `src/lib/google/sync.ts`, `src/lib/google/actions.ts`, `src/lib/google/inbox-data.ts`)
- **Default `gmailScope = "all"`:** Fresh installs default to reading all incoming inbox mail (excluding Promotions/Social/Forums/Chats) and letting Jev System 1 auto-hide noise (`useful: false`, `handledAt` set), rather than `"known"` (which silently dropped 100% of emails whenever a user had 0 applications/cold emails).
- **Cursor reset & self-healing backfill:** Switching `gmailScope` from `"known"` → `"all"` in `saveGoogleSettings` clears `GoogleAccount.historyId = null`. In addition, `runSyncForAccount` checks if `scope === "all"`, `messagesSince(historyId)` returned 0 IDs, and the account has `0` stored `EmailMessage` rows — if so, it automatically triggers the bounded 14-day `searchMessages` backfill so installs whose cursor was parked under `"known"` recover on the very next sync.
- **Clean Inbox & 7-day Digest Fallback:** `loadInbox().unmatched` filters out AI-classified noise (`useful: false` without application/cold-email link or spam rescue), and `refreshEmailDigest()` falls back from a 36-hour window to a 7-day window when no useful mail arrived in the last 36 hours.

#### Base Resume PDF Import (`src/lib/base-resume-pdf.ts`, `src/app/api/resume/pdf/route.ts`, `src/app/api/pdf/route.ts`, `src/lib/google/send.ts`, `src/app/(app)/resume/`)
- **Two-path PDF import modal on `/resume`:** Users click **Import PDF** to either (1) **Use this PDF directly as Base Resume** (instant, preserves exact LaTeX/Figma/Word layout, validates `%PDF-` magic header and 5 MB cap, writes `<DOSSIER_DATA_DIR>/base-resume.pdf` + `baseResumeMode`/`uploadedBaseResumeName`/`uploadedBaseResumeAt` settings, previews inline via same-origin `<iframe src="/api/resume/pdf">` allowed by CSP `default-src 'self'`), optionally also launching AI profile extraction; or (2) **Extract into Profile & themed resume (AI)** via existing `/api/profile/import` → `/profile/import?job=<id>`.
- **Unified Base Resume resolution (`resolveBaseResumePdf`):** Both `GET/POST /api/pdf?doc=base` (Download PDF) and `sendColdEmail(..., { attachBaseResume: true })` call `resolveBaseResumePdf()`, serving the uploaded PDF directly (zero Playwright latency) when `baseResumeMode === "uploaded"` and falling back cleanly to `renderPdf("/print/base")` otherwise. Users can switch between `Uploaded PDF` and `Profile resume` or remove the uploaded PDF at any time.

#### Unified Sync Date / Range Selection Across All Syncs (`src/lib/sync-range.ts`, `src/components/sync-range-picker.tsx`, all sync engines & screens)
- **Single range contract (`syncRangeSchema`, `resolveSyncWindow`):** All manual sync actions (`checkInbox`, `syncGitHubWorkAction`, `syncLearningHistoryAction`, `syncBookmarksAction`, `runNightlyBriefingAction`) accept an optional `{ range?: { preset?: "1d" | "3d" | "7d" | "14d" | "30d" | "60d" | "90d" | "custom"; fromDate?: YYYY-MM-DD; toDate?: YYYY-MM-DD } }`. `resolveSyncWindow()` normalizes reversed dates, clamps lookback safely to `maxDays = 90`, computes UTC `since`/`until` ISO timestamps & day strings, and formats Gmail's search syntax (`newer_than:<N>d` for presets, or `after:YYYY/MM/DD before:<toDate + 1d>` for custom inclusive ranges because Gmail's `before:` operator is exclusive).
- **Per-sync execution semantics:**
  - **Gmail (`src/lib/google/sync.ts`):** Automated hourly polling (`range` omitted, `isExplicit === false`) stays on the fast incremental `historyId` cursor. Explicit manual range syncs (`isExplicit === true`) run a bounded `searchMessages` query (`max <= 120`, 40ms pacing) + range-scoped Spam rescue and only advance `historyId` when unbounded (`!hasUpperBound` or no existing cursor), so inspecting a historical window never corrupts the live incremental cursor.
  - **GitHub (`src/lib/github/sync.ts`):** Applies `[sinceIso, untilIso]` across `PushEvent`/`CreateEvent` branch discovery, PR commits, Commit Search (`committer-date:>=YYYY-MM-DD` or `committer-date:YYYY-MM-DD..YYYY-MM-DD`), and per-branch commits (`&since=...&until=...`), and reflects `window.label` in today's `WORK` digest.
  - **Chrome Learning (`src/lib/learning/chrome-history.ts`, `src/lib/learning/sync.ts`):** Converts `[sinceMs, untilMs]` into Chrome WebKit microsecond timestamps (`last_visit_time >= ? [AND last_visit_time <= ?]`) in SQLite and updates the `LEARNING` digest summary/prompt with `window.label`.
  - **X Bookmarks (`src/lib/bookmarks/sync.ts`):** Filters parsed `bookmarks.jsonl` entries by `bookmarkedAt` within `[since, until]` (up to 500 items) and scopes on-demand re-classification to that range when explicit.
  - **Dashboard Morning Briefing (`src/lib/daily-briefing/schedule.ts`, `src/app/(app)/morning-briefing.tsx`):** Passes the shared `SyncRangePicker` selection into both `Sync Inbox` and `Sync Briefing` (GitHub + Chrome Learning + X Bookmarks + Email digest).
- **Reusable UI (`SyncRangePicker`):** Rendered consistently next to every sync button: `/inbox`, `/work`, `/learning`, `/bookmarks`, Dashboard Morning Briefing, `/outreach`, `Settings → Google`, and `Settings → GitHub & Nightly Briefing`.

#### Categorized, Filterable & Sortable Inbox with Collapsible Application Linking (`src/lib/google/email-categories.ts`, `src/lib/google/inbox-data.ts`, `src/app/(app)/inbox/inbox-screen.tsx`)
- **Categorization tags on every email card:** `resolveEmailCategory()` + `EMAIL_CATEGORY_META` display a consistent color-coded category pill (`Job / Application`, `Cold Outreach`, `Important`, `Personal`, `Finance`, `Security`, `Inbox`, `Noise / Promo`) alongside reply-kind badges (`Interview`, `Offer`, `Question`, `Rejection`, `Acknowledgement`), `Rescued from Spam`, `Needs reply`, linked application pill, and multi-account Gmail badge.
- **Filter tabs, search, account filter & sorting:** `loadInbox()` raises the `unmatched` window to 120 useful emails and also loads up to 50 recent AI-filtered noise emails (`noise`) so users can filter by `All useful`, `Needs reply`, `Job & Outreach`, `Important & Personal`, `Finance & Security`, `Spam rescued`, and `Filtered noise`; search across sender/subject/summary/body/category; filter by Gmail account when >1 account is connected; and sort by `Newest first`, `Oldest first`, `Category`, or `Sender (A–Z)`.
- **Decluttered application linking:** Replaces the permanently expanded `Choose application… + Link + Not job-related` bar on every unmatched card with an expandable inline email body preview (`Show email`), `Mark done`, `Hide`, and a collapsible `Link to app` toggle (shown only when tracked applications exist) with an inline explanation of thread-to-application linking.

#### In-App Encrypted Monid API Key (`src/lib/settings.ts`, `src/lib/job-search/config.ts`, `src/lib/monid-jobs.ts`, `src/app/(app)/settings/job-search-section.tsx`, `src/app/(app)/jobs/monid-jobs-screen.tsx`)
- **Zero-migration encrypted storage:** Adds `monidKeyEnc` to `settingsSchema` in `Setting`, encrypted at rest via AES-256-GCM using the purpose-scoped `JOB_SOURCE_KEY` derived from `DOSSIER_SECRET` (`applySecretChange` / `decryptSecret`). Included in `SECRET_SETTINGS` (`data-export.ts` / `data-import.ts`) so raw ciphertext is never dumped into standard exports, while optional key-included exports decrypt and re-encrypt it cleanly like JSearch/Adzuna.
- **Resolution & secret-free UI contract:** `resolveJobSearchConfig()` resolves `monid` via `keyOf(saved.monidKeyEnc, source.MONID_API_KEY)` — preferring the in-app saved key, falling back to `MONID_API_KEY` if set in `.env`, and reporting `"unreadable"` without silent fallback if `DOSSIER_SECRET` changed. `jobSearchView()` only sends `{ keyState: "none" | "set" | "env" | "unreadable" }` to the browser — never the plaintext key. `withMonid()` in `src/lib/monid-jobs.ts` reads the resolved key from `loadJobSearchConfig()`.
- **Two zero-friction in-app entry points:**
  1. **Settings → Job search → Monid:** Renders a write-only password `KeyField` with an explicit **Save key** button (plus Enter/blur save), **Remove saved key**, and **Test connection** (enabled whenever `keyState` is `"set"` or `"env"`).
  2. **Find jobs (`/jobs`) inline setup card:** When Monid is selected and no key is configured yet, displays an inline **Add your Monid API key** card right above the search form backed by `saveMonidApiKey`, immediately unlocking search without leaving `/jobs` or restarting the desktop app.

#### Non-Blocking Monid Channel Quotes & Profile/Resume Skill Keyword Fallback (`src/lib/monid-jobs.ts`, `src/lib/job-search/profile-keywords.ts`, `src/lib/job-search/profile-keywords-data.ts`, `src/app/(app)/jobs/`)
- **Partial-availability Monid quotes (`inspectPlans`, `searchMonidJobs`, `MonidJobsScreen`):** A single channel failing live schema/route verification no longer sets `ready = false` for the entire batch. `inspectPlans()` marks `ready = availableRuns.length > 0 && quotedCostUsd <= MONID_MAX_BATCH_QUOTE_USD` and returns a sanitized failure reason. The quote card shows which unavailable channel(s) will be skipped, enables approval for the remaining available channels (passing only available `sources` to `runMonidSearch`), and `searchMonidJobs()` skips any mid-flight unavailable channel at `$0` cost without invoking `monid_run`. When zero channels verify or the available total exceeds `$0.05`, the batch remains strictly blocked.
- **X (`scrapecreators /twitter/search-posts`) & `queryParams` support (`monid-jobs.ts`, `monid-x-posts.ts`):** Replaces the unstable `anyapi /twitter.search` route matrix with Monid's top-ranked stable X endpoint (`scrapecreators /twitter/search-posts`, flat `$0.00188/call` `PER_CALL`). `Plan` supports `queryParams` alongside `body`, validated strictly in `quotedPrice()` and dispatched via `monid_run`. `buildXSearchQuery()` compacts long profile-skill queries (up to 4 terms), strips X-only operators (`-filter:replies`), and appends `after:YYYY-MM-DD` (24h UTC). `normalizeMonidPosts()` parses ScrapeCreators `{ success: true, posts: [...] }` (including `note_tweet` full text, `legacy.full_text`, `legacy.created_at` ISO `postedAt`, and `@screen_name` authors) alongside legacy flat `{ found, data: { items } }`, capping to `MONID_RESULTS_PER_SOURCE` (`10`). `runPlan()` also performs up to 3 `monid_get_run` billing finalization fetches if a newly `COMPLETED` run momentarily omits its settled `cost`.
- **Universal 24-hour-only job discovery (`monid-jobs.ts`, `monid-jobs-screen.tsx`):** Every Monid channel requests last-24-hour postings upstream (`after:YYYY-MM-DD` on X, `postedLimit: "24h"` on LinkedIn and Indeed, `freshness: "last_24_hours"` on `context.dev /web/search` for careers/ATS/portals). `isWithinLast24Hours()` strictly drops dated posts older than 24h post-fetch while retaining undated 24h-freshness web snippets; `MonidJobsScreen` enforces `withinLast24hOrIndexed()` client-side and replaces multi-day recency chips with a `Last 24 hours only` indicator pill.
- **Compressed job rows with `View details` dropdown (`monid-jobs-screen.tsx`):** Results render as compact stacked rows (`flex-col gap-2.5`) showing source, evidence kind, freshness (`<time>` or `Last 24h · indexed`), title, company/location/author, 1-line truncated preview, direct `Source` / `Apply` links, and a `View details` / `Hide details` toggle (`aria-expanded`, `aria-controls`). Expanding opens a dropdown with scrollable full evidence (`max-h-72`), published application destinations, and editable `Roles to save` forms; draft role state (`DraftRole[]`) is lifted into `PostReview` so collapsing/re-expanding or switching `Review source` preserves all unsaved edits and save confirmations.
- **Blank-keyword fallback from Profile & Base Resume skills (`buildProfileJobKeywords`, `loadProfileJobKeywords`):** Leaving **Keywords** blank on `/jobs` automatically resolves a concise search query from `prisma.skill` (combined with `latestRole(experience)` when present), falling back to deterministic `Skills` section extraction from an uploaded Base Resume PDF (`readUploadedBaseResumePdf()` + `resumeText()`) if `prisma.skill` is empty, and finally to role/headline. Applied on both the client (`MonidJobsScreen` placeholder/hint + submit) and server (`getMonidQuote` + `profileSearch()`).

#### Meadow Wallpaper & Bright Frosted Glass UI (`public/bg-meadow.jpg`, `src/app/globals.css`, `src/lib/ui-preferences.ts`, `src/app/layout.tsx`, `src/app/(app)/layout.tsx`, `src/app/(app)/surface-toggle.tsx`, `src/app/login/page.tsx`)
- **Cookie-backed SSR surface preference (`SURFACE_STYLE_COOKIE = "dossier_surface"`):** `RootLayout` reads `dossier_surface` (`"glass" | "solid"`, defaulting to `"glass"`) and sets `data-surface` on `<html>` before first paint with zero flash. `SurfaceToggle` in the sidebar footer lets users switch between **Glass mode** and **Solid mode** live alongside `ThemeToggle` (Light / Dark).
- **Unobstructed full-bleed wallpaper (`.almanac-wallpaper`):** Mounted only inside `(app)/layout.tsx` and `login/page.tsx` (never on `/print/*` PDF routes), serving `/bg-meadow.jpg` with **zero white overlay** in light mode (`transparent` veil) and a gentle twilight dim in dark mode.
- **Bright frosted-glass panes & LightningCSS `backdrop-filter` ordering (`@media screen` + `:root[data-surface="glass"]`):**
  - `.almanac-main` is completely transparent (`background: transparent`, `border: 0`, no backdrop wash) so the vivid meadow flows directly between all cards and controls.
  - **Sidebar, Pinned `PageBar`, Page Description Pill, Cards (`.bg-card`, selected cards, board lanes):** Bright luminous frosted glass (`48%–52%` light / `52%–56%` dark) with a diagonal specular sheen (`--glass-sheen`), real optical blur (`--glass-blur-card: blur(26px) saturate(185%) brightness(1.06)`, `--glass-blur-chrome: blur(28px) saturate(190%) brightness(1.06)`), luminous glass borders + subtle outer hairline (`0 0 0 0.5px rgb(10 28 18 / 0.08)`), deep botanical ink (`#07120c`, `#1e3328`), and deeper `--color-mint-text` (`light-dark(#046c4e, #3cd9b3)`) so KPI deltas stay legible over foliage. Every glass rule declares `-webkit-backdrop-filter` **before** unprefixed `backdrop-filter` so Tailwind v4 / LightningCSS never strips standard `backdrop-filter` on Windows WebView2 (Chromium).
  - **Floating Menus & Dialogs (`.almanac-popover`):** Richer frosted glass (`72%` light / `78%` dark, `blur(34px) saturate(195%) brightness(1.04)`) so overlapping popovers stay cleanly readable.
  - **Viewport-Locked Scroll Containment & Unified Grid Rail (`globals.css`, `page-header.tsx`, `dashboard.tsx`, all `(app)/` screens):** On `@media screen`, `.almanac-shell` locks to `height: 100dvh; overflow: hidden;` (`html:has(.almanac-shell)` resets outer scrollbar gutter), `.almanac-sidebar` fills `100%`, and `PageHeader` pins `<PageBar>` (`shrink-0`) strictly above `<div className="almanac-scroll-body flex min-h-0 flex-1 flex-col overflow-y-auto">` (`margin-top: 12px` in glass mode) — so scrolled cards clip strictly below the Good Morning / page bar and never pass behind the navbar or header. `PAGE_CONTAINER_CLASS` (`max-w-[1440px] px-4 sm:px-6 lg:px-8`) and `.almanac-pagebar-wrap` share identical left/right edges across every screen; `overviews.tsx` avoids double horizontal padding via `inset={false}` on `DashboardOverview`; and `Dashboard` stacks `NeedsYou` + `BriefingPanels` in the left column beside sticky `Calendar` to eliminate vertical dead space.
  - **Immediate Frosted Skeletons & From-Zero Micro-Interactions (`screen-skeleton.tsx`, `overviews.tsx`, `dashboard-calendar.tsx`, `animated-number.tsx`, `charts.tsx`, `activity-chart.tsx`, `funnel-chart.tsx`, `morning-briefing.tsx`):** Route `loading.tsx` skeletons and `<Suspense fallback={<OverviewSkeleton />}>` render immediately (zero 150ms delay) with `.almanac-shimmer` frosted light-sweep cards inside the exact pinned `PageBar` + `.almanac-scroll-body` geometry. KPI tiles animate values from `0` via `AnimatedNumber` (ease-out cubic), vertical bars grow from `scaleY(0)` (`.almanac-bar-rise` with per-bar stagger), horizontal bars/funnels expand from `scaleX(0)` (`.almanac-bar-expand`), progress rings sweep from `0 100` (`.almanac-ring-draw`), and heatstrips pop in sequentially (`.almanac-heat-pop`), all gated by `prefers-reduced-motion: no-preference`.
  - **Zero-Shift Tab & Route Transitions (`globals.css`, `(app)/template.tsx`, `tabs.tsx`):** `.almanac-scroll-body` reserves `scrollbar-gutter: stable`, all in-page tabs and filter pills keep constant `font-medium` + `tabular-nums`, and `(app)/template.tsx` + `TabsContent` apply a 160ms opacity-only fade (`@keyframes almanac-tab-in`).
  - **Accessibility & Print Safety:** Automatically raises glass opacity and clears blur under `@media (prefers-reduced-transparency: reduce)`, respects `prefers-reduced-motion`, and resets viewport lock + glass overrides + wallpaper under `@media print`.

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

    StartEmbeddedPG --> EnsureDatabase: pg_isready OK (timeout 30s)
    StartEmbeddedPG --> ShowFatalError: PG failed to start
    EnsureDatabase --> RunMigrations: DB "dossier" ready

    RunMigrations --> SpawnSidecar: prisma migrate deploy + seed.mjs OK
    RunMigrations --> ShowFatalError: Migration failed

    SpawnSidecar --> PollHealth: Node sidecar spawned
    PollHealth --> PollHealth: Non-200 / ECONNREFUSED (retry 200ms, max 60s)
    PollHealth --> NavigateApp: GET /api/health == 200
    PollHealth --> ShowFatalError: Timeout (60s) or sidecar crashed

    NavigateApp --> Running: WebView loads /api/desktop/session?token=... (boot_ready=true)
    ShowFatalError --> ShuttingDown: User clicks Window [X] (boot_ready=false)
    Running --> HiddenInTray: User clicks Window [X] (boot_ready=true)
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
| `config.rs` | `DesktopConfig`, `RuntimePaths`, `normalize_host_path()`, `load_config()`, `pick_port()`, `generate_launch_token()` | Resolves Tauri `app_data_dir()`, strips Windows `\\?\` / `\\?\UNC\` verbatim path prefixes so Node.js/Prisma never fail with `EISDIR: lstat 'C:'`, parses optional `config.json`, chooses preferred port `34821` (or OS ephemeral port if bound), generates 32-byte cryptographically random hex `launch_token`. |
| `db.rs` | `ManagedDatabase`, `start_or_connect()`, `stop()` | If `config.database_url` is set, returns external URL. Otherwise configures `postgresql_embedded::PostgreSQL` (`timeout = 30s`) with `data_dir = <AppData>/pgdata`, `installation_dir = <AppData>/pg-bin`, `host = "127.0.0.1"`, ephemeral port, cleans up orphaned `postmaster.pid` processes before `start()`, appends `pgdata/start.log` tail on startup errors, creates DB `dossier` if absent, and guarantees `postgresql.stop()` on shutdown. |
| `sidecar.rs` | `ManagedSidecar`, `run_migrations()`, `spawn_server()`, `wait_for_health()`, `stop()` | Resolves bundled `resources/sidecar` (normalized without `\\?\`) or repo root (dev), runs `prisma migrate deploy` + `seed.mjs`, spawns `node server.js` with `HOSTNAME=127.0.0.1`, `PORT`, `DOSSIER_DESKTOP=1`, `DOSSIER_DATA_DIR`, `DOSSIER_DESKTOP_LAUNCH_TOKEN`, `DATABASE_URL`, polls `GET /api/health` with 200ms backoff up to 60s (accommodating cold Windows startups), and kills the child process cleanly on exit. |
| `tray.rs` | `setup_tray()`, `show_main_window()` | Registers OS system tray icon with menu items: `Open Dossier`, separator, `Open Data Folder`, separator, `Quit Dossier`. Intercepts `WindowEvent::CloseRequested` to `window.hide()` only after `boot_ready == true` (otherwise runs clean shutdown so a failed splash screen is never trapped in the tray). |
| `lib.rs` | `AppState`, `is_internal_url()`, `run()` | Sole creator of the `"main"` WebView window (`tauri.conf.json` keeps `app.windows = []` to avoid duplicate-label startup panics). Wires `tauri-plugin-single-instance`, `tauri-plugin-opener`, `tauri-plugin-log`, `on_navigation` interceptor (opens non-loopback `http(s)://` URLs like Google/GitHub OAuth & job postings in system browser), spawns async boot task, and executes ordered teardown (`sidecar.stop()` → `db.stop()`) on Quit. |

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
    └── node_modules/           # Minimal prisma CLI + dotenv + bundled fieldtheory CLI (`bin/ft.mjs`)
```

### Build Command Flow

```text
1. npx prisma generate
2. npm run build                    # Produces .next/standalone + .next/static
3. node scripts/prepare-desktop-sidecar.mjs
                                    # Stages server/, tools/, and portable node binary
                                    # Materializes Windows directory symlinks/junctions in
                                    # .next/standalone/.next/node_modules/ (Turbopack hashed externals)
                                    # and verifies zero symlinks remain before writing manifest.json
4. npm run desktop:build            # Runs scripts/build-desktop.mjs: auto-loads TAURI_SIGNING_PRIVATE_KEY
                                    # from ~/.tauri/almanac.key when present, compiles Rust shell,
                                    # and bundles resources/sidecar + signed updater artifacts (.exe/.msi/.dmg/.sig)
```

> **Why explicit symlink materialization is required:** Next.js 16 Turbopack emits hashed external package symlinks (such as `@prisma/client-<hash>`) inside `.next/standalone/.next/node_modules/`. On Windows, Node's `cpSync(..., { dereference: true })` does not dereference directory junctions/symlinks, causing Tauri's resource copier to drop the target and crash at runtime with `Cannot find module '@prisma/client-<hash>/runtime/client'`. `materializeSymlinks()` resolves each symlink via `realpathSync`, replaces it with a real recursive copy, and runs a post-staging `findSymlinks()` assertion. `src-tauri/build.rs` emits `cargo:rerun-if-changed=resources/sidecar/manifest.json` so Cargo always re-syncs bundled resources after `desktop:prepare`.

---

## 5. In-App Auto-Updater & CI/CD Release Pipeline (`ADR-019`)

### 5.1 Loopback Control Bridge & Pre-Install Teardown

To keep `withGlobalTauri: false` and strict `connect-src 'self'` CSP intact (`ADR-005`), the Tauri supervisor exposes a loopback-only HTTP control server (`src-tauri/src/control.rs`) on `127.0.0.1:<ephemeral>` guarded by a per-launch 256-bit CSPRNG bearer token (`DOSSIER_DESKTOP_CONTROL_PORT` / `DOSSIER_DESKTOP_CONTROL_TOKEN`) injected into the Next.js sidecar environment:

| Layer | Module | Responsibility |
| --- | --- | --- |
| Rust Updater | `src-tauri/src/updater.rs` | Checks `tauri-plugin-updater` signed `latest.json` first (Ed25519 minisign), falls back to GitHub Releases API when `latest.json` is absent (404), never downgrades on signature failure, streams download progress, and updates the System Tray tooltip. |
| Rust Control Server | `src-tauri/src/control.rs` | Constant-time bearer-authenticated `GET /update/status`, `POST /update/check`, and `POST /update/install` strictly on `127.0.0.1`. |
| Next.js API Proxy | `src/app/api/desktop/update/route.ts` | Session-protected (`verifySession()`), desktop-only (`404` outside `DOSSIER_DESKTOP=1`) proxy to the Rust control bridge. |
| Sidebar & Dialog UI | `src/app/(app)/update-button.tsx` | Renders the sidebar **Updates** button; highlights with an animated notification dot and version pill when a newer release is found; opens a frosted glass dialog with release notes, live download progress bar, and one-click **Update & Restart**. |
| System Tray & About | `src-tauri/src/tray.rs`, `src/app/(app)/settings/about-section.tsx` | Adds **Check for Updates…** to the OS tray menu (dispatching `almanac:open-update-dialog`) and an **Open desktop updater** shortcut in Settings → About. |

**Safe Windows Upgrade Sequence (`src-tauri/src/lib.rs` + `updater.rs`):**
1. Download & cryptographically verify the update payload *while Almanac is still running*. If download or signature verification fails, the app & PostgreSQL stay untouched.
2. Broadcast `status: "installing"` and wait `500ms` so the UI displays `"Closing local database & installing update…"`.
3. Execute `stop_managed_runtime()` (`sidecar.stop()` → `database.stop().await`) so bundled `node.exe` is unlocked and PostgreSQL WAL flushes cleanly (`pg_ctl stop -m fast`).
4. Invoke `update.install(bytes)` (Windows NSIS `installMode: "passive"`) or launch the verified GitHub Release NSIS `.exe` with `/P /R`, then call `app.exit(0)`. User data in `%APPDATA%\me.aien.dossier\pgdata` is completely preserved across upgrades.

### 5.2 CI/CD Release Pipeline (`.github/workflows/desktop-release.yml`)

Triggered on `push` of git tags matching `v*` (or manual `workflow_dispatch`). Developers bump all three manifests atomically via `npm run desktop:version -- <semver>`:

| Runner | Target Triple | Output Artifacts |
| --- | --- | --- |
| `windows-latest` | `x86_64-pc-windows-msvc` | `Almanac_<ver>_x64-setup.exe` (NSIS) + `.sig`, `Almanac_<ver>_x64_en-US.msi` |
| `macos-latest` | `aarch64-apple-darwin` | `Almanac_<ver>_aarch64.dmg` + `.app.tar.gz.sig` |
| `macos-15-intel` | `x86_64-apple-darwin` | `Almanac_<ver>_x64.dmg` + `.app.tar.gz.sig` |

> **Branding vs. Storage Compatibility (ADR-016):** User-facing window titles, tray menus, splash screen, product name (`productName: "Almanac"`), icons (editorial serif `"A"`), and repository/release redirects (`https://github.com/Arya-shivam/dossier`) use **Almanac**, while internal bundle/storage identifiers (`identifier: "me.aien.dossier"`, `%APPDATA%\me.aien.dossier`, `DOSSIER_*` env vars, database name `dossier`, and HKDF crypto contexts) are intentionally preserved so existing desktop installs keep their PostgreSQL database, encrypted keys, OAuth tokens, and uploaded Base Resume PDF without migration.

Each job:
1. Checks out repo, sets up Node 24 + Rust stable + Yarn (via Corepack).
2. Runs `yarn install --immutable`, `yarn prisma generate`, `yarn build`.
3. Runs `node scripts/prepare-desktop-sidecar.mjs` to stage `.next/standalone`, Prisma tools, and the runner's matching Node 24 binary.
4. Checks whether `secrets.TAURI_SIGNING_PRIVATE_KEY` is configured: when present, enables `includeUpdaterJson: true` and signed `.sig` artifacts (`latest.json` published automatically); when absent, gracefully builds unsigned installers (`createUpdaterArtifacts: false`) without failing CI.
5. Publishes the live GitHub Release (`releaseDraft: false`) so installed Almanac Desktop apps detect the update on their next check and highlight the Update button dot.

---

## 6. Verification & Test Plan

| Layer | Test Type | Verification Criteria |
| --- | --- | --- |
| `src/lib/desktop-bootstrap.ts` | Vitest unit tests | Data dir per OS; secret generation idempotency & `0600` perms; single-use launch token rejection on replay/tamper/wrong length. |
| `src/lib/env.ts` | Vitest unit tests | Strict web mode unchanged (`parseEnv({})` still fails); `DOSSIER_DESKTOP=1` hydrates secret/data dir/sentinel password; control bridge & PDF env overrides validated. |
| `src/lib/pdf/render.ts` | Vitest unit tests | Explicit `DOSSIER_CHROME_EXECUTABLE` honored; desktop mode tries system `msedge`/`chrome` before bundled Chromium and falls back cleanly on launch error. |
| `src/proxy.ts` | Vitest unit tests | Existing auth/CSP/connector tests pass; `/api/desktop/session` bypasses cookie gate while `/api/desktop/update` and other `/api/desktop/*` stay 401 when signed out. |
| `src/app/(app)/update-button.test.tsx` | Vitest + RTL tests | Highlights Update button with glowing dot + version pill when an update is available (expanded & collapsed), renders release notes & live download progress bar, responds to System Tray `OPEN_UPDATE_DIALOG_EVENT`. |
| `src-tauri/` | `cargo check` / `cargo test` | Rust shell compiles cleanly on Windows MSVC; unit tests verify port allocation, token generation, constant-time bearer auth, semver comparison, signature anti-downgrade detection, trusted asset host validation, and `tauri.conf.json` updater pubkey/endpoints. |
| Full E2E Smoke (Release) | Manual / CI smoke | Install `.exe`/`.dmg` on clean VM without Docker or Node installed → launch → dashboard loads → push newer `vX.Y.Z` tag → verify sidebar Update dot lights up → click **Update & Restart** → confirm in-place upgrade & data preserved. |
