# 03 — Architecture Decision Records (ADRs)

> Every significant architectural choice for **Dossier Desktop (Option C)** is recorded here with its context, options evaluated, concrete codebase evidence, trade-offs, and conditions under which we would revisit the decision.

---

## Index

- [ADR-001: Tauri v2 vs. Electron vs. PWA vs. Pure Native Rewrite](#adr-001-tauri-v2-vs-electron-vs-pwa-vs-pure-native-rewrite)
- [ADR-002: Next.js Standalone Sidecar vs. Rewriting Backend in Rust/Zig](#adr-002-nextjs-standalone-sidecar-vs-rewriting-backend-in-rustzig)
- [ADR-003: Embedded PostgreSQL vs. SQLite vs. PGlite vs. Hosted Neon](#adr-003-embedded-postgresql-vs-sqlite-vs-pglite-vs-hosted-neon)
- [ADR-004: System Edge/Chrome CDP vs. Bundled Chromium vs. Typst/WeasyPrint for PDFs](#adr-004-system-edgechrome-cdp-vs-bundled-chromium-vs-typstweasyprint-for-pdfs)
- [ADR-005: Loopback Security & One-Time Launch Token Auto-Session](#adr-005-loopback-security--one-time-launch-token-auto-session)
- [ADR-006: System Tray Daemon & In-Process Background Schedulers](#adr-006-system-tray-daemon--in-process-background-schedulers)
- [ADR-007: OAuth & Public Multi-User Distribution Strategy](#adr-007-oauth--public-multi-user-distribution-strategy)
- [ADR-008: Build, Distribution, Signing & AGPL-3.0 Compliance](#adr-008-build-distribution-signing--agpl-30-compliance)
- [ADR-009: Integration Sync Resilience & Windows Desktop Runtime Hardening](#adr-009-integration-sync-resilience--windows-desktop-runtime-hardening)

---

## ADR-001: Tauri v2 vs. Electron vs. PWA vs. Pure Native Rewrite

- **Status:** Accepted
- **Context:** We want non-technical users to download and run Dossier locally with zero server cost (\$0/month), zero Docker setup, native window/tray integration, and minimal RAM/disk footprint.

### Options Considered

1. **Tauri v2 (Chosen)**
   - Uses OS-provided WebView2 (Windows) / WKWebView (macOS) instead of bundling Chromium.
   - Tiny native binary (~5–10 MB for the Rust shell), native system tray, single-instance lock, clean child-process lifecycle, and built-in GitHub Actions bundling (`.exe`, `.msi`, `.dmg`).
2. **Electron**
   - Bundles a complete Chromium runtime + Node.js (~150+ MB baseline before app assets).
   - Consumes ~350–600 MB RAM idle and forces another Chromium copy onto users who already have Edge/Chrome.
   - Advantage: 100% TypeScript (no Rust). Disadvantage: noticeably heavier download & memory footprint, especially when paired with an embedded database.
3. **Progressive Web App (PWA) / Hosted SaaS**
   - Still requires a hosted server + database (recurring monthly cost + privacy/GDPR liability + Google CASA verification for Gmail).
   - Cannot run local OS crons, local Chrome History sync, or local Ollama seamlessly.
4. **Pure Native Rewrite (Rust/egui, Zig, SwiftUI, WinUI)**
   - Lowest possible RAM (~20–40 MB), but would require rewriting ~100% of Dossier's React 19 UI, Radix primitives, Tailwind styling, drag-and-drop resume builder (`@dnd-kit`), and print CSS templates — months of engineering and permanently splitting web vs. desktop codebases.

### Decision & Rationale
Choose **Tauri v2**. It eliminates the ~150 MB Chromium Tax of Electron while preserving 100% of Dossier's React UI and keeping the Rust surface area to ~400 lines of set-and-forget OS supervision code.

### Trade-offs & Revisit Trigger
- **Trade-off:** Cross-platform subtle rendering differences exist between Windows WebView2 (Chromium) and macOS WKWebView (WebKit), requiring visual smoke testing on macOS.
- **Revisit if:** WKWebView CSS/Web API incompatibilities break core drag-and-drop or rich-editor interactions and cannot be polyfilled.

---

## ADR-002: Next.js Standalone Sidecar vs. Rewriting Backend in Rust/Zig

- **Status:** Accepted
- **Context:** Dossier already has a mature, tested backend in `src/` (Next.js 16 App Router, Server Actions, API routes, Prisma 7 ORM, `jose` JWE encryption, `@anthropic-ai/sdk`, `openai`, `ollama`, `@modelcontextprotocol/server`, 6 background schedulers, and 98+ Vitest tests). The primary maintainer develops in TypeScript/React, not Rust or Zig.

### Options Considered

1. **Bundle Next.js `output: "standalone"` as a Managed Node.js Sidecar (Chosen)**
   - `next.config.ts` *already* sets `output: "standalone"`.
   - Zero backend code duplication: every new feature written in TypeScript immediately works in both Docker/Web and Desktop.
   - Startup takes ~1–2 seconds; idle RAM is ~80–110 MB.
2. **Rewrite Backend in Rust (Tauri Commands) or Zig**
   - Would save ~60–80 MB of RAM compared to Node.js.
   - Would require rewriting Prisma ORM queries, 35 migrations, AI SDK clients, MCP server, Gmail/GitHub OAuth, `mammoth`/`unpdf` document parsers, and all tests in Rust/Zig.
   - High maintenance burden for a TypeScript maintainer; web/Docker deployment would immediately diverge.
3. **Static Next.js Export (`output: "export"`) + Rust Backend**
   - Incompatible with Next.js Server Components, Server Actions (`"use server"`), `src/proxy.ts`, and `/print/*` SSR resume routes.

### Decision & Rationale
Run the **Next.js standalone server as a local sidecar** supervised by Tauri. This achieves **95% TypeScript / 5% Rust** maintainability while giving users a 1-click native desktop experience.

### Trade-offs & Revisit Trigger
- **Trade-off:** Bundling a portable Node.js 24 binary adds ~28–35 MB compressed to the installer and ~90 MB RAM at runtime.
- **Revisit if:** Node.js memory footprint becomes a primary user complaint on 4 GB RAM machines, at which point hot paths (e.g., background cron workers) can be incrementally offloaded to Rust without rewriting Next.js UI routes.

---

## ADR-003: Embedded PostgreSQL vs. SQLite vs. PGlite vs. Hosted Neon

- **Status:** Accepted
- **Context:** Desktop users must **never** install Docker or configure PostgreSQL manually. We audited `prisma/schema.prisma`, `prisma/migrations/`, and `src/` to evaluate whether SQLite could replace PostgreSQL on desktop.

### Codebase Audit Findings (Hard Evidence)
Our grep audit of the live repository revealed **deep PostgreSQL coupling**:
1. **35 existing PostgreSQL migration files** in `prisma/migrations/`.
2. **PostgreSQL `citext` extension** (`prisma/schema.prisma` lines 36 & 56: `Skill.name @db.Citext`, `Language.name @db.Citext`) for case-insensitive unique skill/language deduplication.
3. **Row-level pessimistic locks (`SELECT ... FOR UPDATE`)** across 4 transactional workflows:
   - `src/lib/agent/draft.ts:171`
   - `src/lib/application-create.ts:107, 122`
   - `src/lib/opportunities-data.ts:172`
   - `src/lib/status-changes.ts:25, 56`
4. **PostgreSQL transactional advisory locks:** `src/lib/connector/tools.ts:497` executes `SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`.
5. **Raw Postgres SQL** in `src/lib/auth/login-throttle.ts:28-32` and `@prisma/adapter-pg` in `src/lib/prisma.ts`.

### Options Considered

1. **Embedded PostgreSQL (`postgresql_embedded` Rust Crate) (Chosen)**
   - Runs official PostgreSQL 16 binaries locally on `127.0.0.1:<ephemeral_port>` with data stored in `<AppData>/me.aien.dossier/pgdata`.
   - **100% SQL, extension (`citext`), lock (`FOR UPDATE`, `pg_advisory_xact_lock`), and migration compatibility** — ZERO schema drift, ZERO Prisma rewrite!
   - Idle RAM: ~30–45 MB (tiny compared to Docker Desktop's 1.5–4 GB).
   - Supports optional `database_url` override in `config.json` for users who want Neon or a remote Postgres DB.
2. **SQLite (`@prisma/adapter-better-sqlite3`)**
   - Pros: Zero extra process, ~5 MB RAM, single `.db` file.
   - Cons: **Breaks immediately** on `citext`, `FOR UPDATE`, `pg_advisory_xact_lock`, `hashtextextended`, and all 35 Postgres migrations. Would force maintaining two parallel Prisma schemas, two migration histories, and conditional SQL branching across 7+ server modules.
3. **PGlite (PostgreSQL compiled to WASM inside Node.js)**
   - Pros: Single process, no separate OS daemon.
   - Cons: Single-connection constraint causes contention between Next.js SSR, Server Actions, 6 background crons, and Prisma CLI `migrate deploy` (which requires a TCP Postgres socket or custom proxy). Less battle-tested for long-running multi-month desktop databases than native PostgreSQL binaries.
4. **Hosted Free-Tier Neon / Supabase**
   - Pros: Zero local DB management.
   - Cons: Breaks offline-first privacy promise, requires every end user to create a Neon account and paste a connection string, and hits free-tier cold-start/storage limits. (Still supported as an *optional* power-user override via `config.json`!)

### Decision & Rationale
Use **Embedded PostgreSQL managed by Tauri (`postgresql_embedded`)** by default, with an optional `database_url` escape hatch in `config.json`. This preserves 100% feature and test parity with Dossier's server codebase at zero user-setup cost.

### Trade-offs & Revisit Trigger
- **Trade-off:** First launch downloads (~35 MB) or unpacks official PostgreSQL binaries into `<AppData>/pg-bin` (taking ~3–8 seconds once; cached permanently thereafter). Requires clean `pg_ctl stop -m fast` on quit so WAL flushes cleanly.
- **Revisit if:** Dossier's raw Postgres SQL (`FOR UPDATE`, advisory locks, `citext`) is ever abstracted behind a dialect-neutral storage interface AND installer size needs to drop below 20 MB.

---

## ADR-004: System Edge/Chrome CDP vs. Bundled Chromium vs. Typst/WeasyPrint for PDFs

- **Status:** Accepted
- **Context:** `src/lib/pdf/render.ts` renders `/print/*` HTML/CSS routes to PDFs via `playwright-core` so downloaded resumes match the live browser preview exactly.

### Options Considered

1. **System Edge / Chrome via `playwright-core` CDP Fallback (Chosen)**
   - Keeps `playwright-core` (~1.5 MB) and launches the user's already-installed **Microsoft Edge** (pre-installed on 100% of Windows 10/11 PCs) or **Google Chrome** in headless mode via `channel: "msedge"` / `channel: "chrome"`.
   - Falls back to bundled Playwright Chromium if installed (preserving 100% Docker compatibility).
   - **Saves ~150 MB** from the desktop installer while keeping pixel-identical print output!
2. **Bundle Playwright's Chromium Headless Shell in Installer**
   - Bloats installer by ~150 MB and forces shipping Chromium security updates with every Dossier release.
3. **Replace with Typst / WeasyPrint / React-PDF**
   - Would require rewriting all resume & cover-letter themes (`src/app/print/`) in a second layout engine, breaking the "PDF matches live HTML preview" guarantee (`RES-5`, `RES-7`).

### Decision & Rationale
Use **System Edge/Chrome CDP auto-detection** in desktop mode (`DOSSIER_DESKTOP=1`), with explicit overrides (`DOSSIER_CHROME_EXECUTABLE`, `DOSSIER_PDF_CHANNEL`) and automatic fallback to Playwright's bundled Chromium.

### Trade-offs & Revisit Trigger
- **Trade-off:** On a rare macOS or minimal Linux machine with neither Chrome nor Edge installed, PDF export prompts the user to install Chrome/Edge (or specify `DOSSIER_CHROME_EXECUTABLE`).
- **Revisit if:** macOS users without Chrome/Edge become a frequent support issue, in which case we can offer a 1-click "Download PDF Engine" button inside Settings that runs `playwright-core install --only-shell chromium` into `<AppData>/browsers`.

---

## ADR-005: Loopback Security & One-Time Launch Token Auto-Session

- **Status:** Accepted
- **Context:** In Docker mode, users must manually hash `DOSSIER_PASSWORD` and generate `DOSSIER_SECRET`. In Desktop mode, requiring a CLI setup or typing a password every morning ruins the native desktop UX — yet completely disabling authentication on `127.0.0.1` would let any malicious website or local script exfiltrate resumes via cross-origin/DNS-rebinding requests.

### Options Considered

1. **Auto-Generated `desktop-secret` + Single-Use Launch Token → Standard JWE Cookie (Chosen)**
   - On first boot, `desktop-bootstrap.ts` generates a 48-byte random `DOSSIER_SECRET` stored at `<AppData>/desktop-secret` (`0600`).
   - On every boot, Tauri generates a 256-bit ephemeral `DOSSIER_DESKTOP_LAUNCH_TOKEN` passed via env to Node.js and opens `/api/desktop/session?token=<nonce>` once.
   - Next.js verifies the nonce in constant time, burns it immediately, and issues the **exact same encrypted `dossier_session` HttpOnly JWE cookie** used in web mode.
   - All existing auth gates (`proxy.ts`, `getSession()`, `verifySession()`, `action()`) stay active without weakening security.
2. **Bypass Authentication Completely When `DOSSIER_DESKTOP=1`**
   - Rejected: exposes every API route (`/api/pdf/*`, `/api/export`, Settings) to any local process or DNS-rebinding attack in the user's browser.
3. **Force Password Creation Wizard on First Launch**
   - Rejected as default: unnecessary friction for single-user personal laptops protected by OS login / FileVault / BitLocker. (Can be added later as an opt-in "Require Lock Password" setting.)

### Decision & Rationale
Use the **One-Time Launch Token Handshake** (`ADR-005`). It gives users instant 0-click login while preserving Dossier's defense-in-depth cookie & CSRF model.

---

## ADR-006: System Tray Daemon & In-Process Background Schedulers

- **Status:** Accepted
- **Context:** `src/instrumentation.ts` runs 6 in-process schedulers:
  1. `startJobSweep` (AI job retention cleanup)
  2. `startBackupSchedule` (nightly 03:00 JSON backup)
  3. `startInboxSchedule` (Gmail sync)
  4. `startAgentSchedule` (daily job agent)
  5. `startStartupsSchedule` (daily startups refresh)
  6. `startNightlyBriefingSchedule` (midnight GitHub/Chrome/X briefing)

### Decision & Rationale
Closing the main Dossier window (`[X]`) **hides the window to the OS System Tray** instead of quitting the process. Only clicking **Tray → Quit Dossier** triggers graceful shutdown (`sidecar.stop()` → `pg_ctl stop -m fast`).
- Keeps all 6 background schedulers alive while the user's laptop is awake.
- Frees WebView GPU/UI overhead while minimized.
- Single-instance plugin (`tauri-plugin-single-instance`) guarantees that double-clicking the desktop shortcut again restores and focuses the existing window instead of spawning a second conflicting server/database.

---

## ADR-007: OAuth & Public Multi-User Distribution Strategy

- **Status:** Accepted
- **Context:** Dossier integrates with **Google (Gmail `gmail.readonly`, `gmail.send` & Calendar)** and **GitHub**. Gmail scopes are classified by Google as **Restricted Scopes**, meaning a centrally published OAuth app serving >100 public users requires an annual **Google CASA Tier-2 security audit** (\$500–\$4,500+/year) plus a verified privacy policy & domain.

### Options Considered

1. **Phased Public Strategy (Chosen)**
   - **Phase A (Immediate — \$0/month):** Keep Dossier's built-in **Settings → Google** BYO OAuth client support + fix the preferred loopback port (`34821`) and open Google OAuth in the **system browser** (never WebView, complying with RFC 8252 & avoiding Google's `disallowed_useragent` block). Provide an interactive 3-minute setup guide right inside Settings.
   - **Phase B (Growth — Zero Audit Friction for Email):** Add **IMAP / SMTP (App Password)** support as an alternative email sync provider so users with Gmail, Outlook, iCloud, Fastmail, or Proton Bridge can sync recruiter emails without touching Google Cloud Console.
   - **Phase C (Scale — Optional):** Only if Dossier reaches broad adoption and sponsorship funding, sponsor a verified central Desktop OAuth client (using PKCE + loopback redirect) so Gmail connects in 1 click.
2. **Ship Hardcoded Unverified OAuth Client Secret in Desktop Binary**
   - Rejected: Google caps unverified apps at 100 test users, displays a frightening "Google hasn't verified this app" screen, and bundling a Web client secret in a public binary violates OAuth security best practices.

### Decision & Rationale
Open OAuth flows (both **Google** and **GitHub**) in the **system browser** returning to loopback `127.0.0.1:34821` (exempted in `src/proxy.ts` when `DOSSIER_DESKTOP=1` and verified via each route's 10-minute HS256 signed `state` JWT), retain BYO OAuth credentials in Settings for v1, and plan IMAP/SMTP as the zero-audit mass-market upgrade.

---

## ADR-008: Build, Distribution, Signing & AGPL-3.0 Compliance

- **Status:** Accepted
- **Context:** `package.json` declares `"license": "AGPL-3.0-only"`. Distributing compiled desktop installers to external users introduces two real-world requirements: OS Gatekeeper/SmartScreen warnings and open-source license compliance.

### Decisions
1. **Distribution Hosting:** Publish installers via **GitHub Releases** built by `.github/workflows/desktop-release.yml` (**\$0/month** bandwidth & build minutes for public repos).
2. **Code Signing Path:**
   - **v1 (Unsigned / Community Beta):** Document the one-time Windows SmartScreen ("More info → Run anyway") and macOS Gatekeeper ("Right-click → Open") steps clearly in Release Notes.
   - **v1.x (Production Signing):** Plug Apple Developer ID (\$99/yr, notarization via `xcrun notarytool`) and Windows Azure Trusted Signing (~\$10/mo) secrets directly into the already-wired GitHub Actions workflow (`TAURI_SIGNING_PRIVATE_KEY`, Apple/Windows signing env vars).
3. **Auto-Updater:** Tauri v2's `tauri-plugin-updater` can consume a static `latest.json` manifest attached to GitHub Releases once code signing keys are configured.
4. **AGPL-3.0-only Compliance:**
   - Include `LICENSE` in the installer resources and link the exact source git commit/tag in the About dialog & GitHub Release notes.
   - Ensure any modifications to the bundled Next.js app or `src-tauri/` shell remain publicly available under AGPL-3.0-only (and verify third-party crates/binaries like PostgreSQL License and MIT/Apache-2.0 crates are AGPL-3.0 compatible — all selected crates are MIT/Apache-2.0 and PostgreSQL uses the permissive PostgreSQL License).

---

## ADR-009: Integration Sync Resilience & Windows Desktop Runtime Hardening

- **Status:** Accepted
- **Context:** Live end-to-end testing of Dossier Desktop on Windows (`v1.9.2-desktop.1` → `v1.9.2-desktop.2`) surfaced two classes of real-world issues: (1) Windows/Tauri packaging & startup edge cases, and (2) external API sync failures across Gmail, GitHub, and Chrome Learning History.

### Decisions & Rationale

1. **Gmail Sync: Hourly Default + Structured `403` Rate-Limit Backoff + Bounded Batches + Safe Checkpointing**
   - **Problem observed:** First-time Gmail sync fetched 212 full messages back-to-back without pacing or retry, triggering Gmail's per-user burst limit (`HTTP 403 userRateLimitExceeded`). `googleFetch` treated every `403` as an OAuth permission failure, threw away all 150+ already-fetched messages in memory, left `historyId = null`, and restarted from zero on the next run. Additionally, polling every 10 minutes wasted quota and battery.
   - **Decision:**
     - Default `gmailInterval` to **60 minutes (hourly)**.
     - Parse Google's structured error JSON in `googleFetch`; retry transient `GET` rate limits (`429`, `403 userRateLimitExceeded` / `rateLimitExceeded`) up to 3 times with **exponential backoff + jitter**, while never blind-retrying `POST /messages/send` (no duplicate emails). Map exhausted quota errors to `GoogleError("quota")` rather than `"scope"`.
     - Cap first-sync backfill (`newer_than:14d`, `max: 60` + `20` spam) and add `40ms` light pacing on batches > 10 messages (~125 units/s vs. Gmail's 250 units/s cap).
     - **Persist progress safely:** Always upsert fetched emails to PostgreSQL before rethrowing mid-batch errors, and advance `historyId` *only* after a complete batch succeeds.
     - **Jev-first System 1 Email Classification:** Instead of invoking slow System 2 generative LLMs (Codex/Ollama at ~5s/email) for routine email classification, make **TypeSafe AI Jev** the primary email classifier. Bundle 7 atomic questions (5 Nouls + companion Noul `has_specific_reply_kind` + 5-option `reply_kind` Choice) into a **single parallel request** per email with `mapConcurrent(..., 8)`, so an entire 60-email batch classifies in ~1–2 seconds with full `useful`, `category`, `kind`, `summary`, code-derived `suggestedStatus`, and `autoHandle`. Escalate to System 2 (`readReply`, still bounded by `MAX_DEEP_AI_READS = 15`) **only** when a linked Application reply is `INTERVIEW` or `QUESTION` (needing free-form `confirmedAt` timestamp / `questions[]` extraction), or as a fallback when no Jev key is configured. Also backfill up to `40` previously unclassified emails per sync pass so existing inbox backlogs clear immediately once Jev is enabled.

2. **GitHub Sync: Multi-Account Attribution, Feature-Branch Discovery & Desktop OAuth Callback**
   - **Problem observed:** Developers commonly push to company org repos using a work GitHub account (`@iamaryaHK`) while their local `git config user.email` resolves to their personal GitHub handle (`@Arya-shivam`). Because GitHub omits `payload.commits` on private/org `PushEvent`s and `syncGitHubWork` only checked `author.login === account.username` and ignored `CreateEvent` / open-PR commits, active org repos showed `0 commits`. Furthermore, `/api/github/callback` failed in Desktop mode because `src/proxy.ts` only exempted `/api/google/callback`.
   - **Decision:**
     - Discover branches from both `PushEvent` (`ref` + `head`) and `CreateEvent` (`ref_type === "branch"`), and fetch commits from open PRs authored by the account (`/pulls/{number}/commits`).
     - Learn the developer's local git author login/email from commits they explicitly pushed (`PushEvent.payload.head`) or opened in PRs, plus match across all connected `GitHubAccount` usernames — capturing cross-account commits without misattributing teammates' commits.
     - Mirror `/api/google/callback` in `src/proxy.ts` and `/api/github/callback/route.ts` for Desktop system-browser OAuth.

3. **Chrome Learning History: Auto-Sync on Profile Switch**
   - **Problem observed:** Choosing a different Chrome profile in `/learning` persisted `chromeHistoryPath` without refreshing the digest, making profile switching look broken until the user manually clicked **Sync Chrome History**.
   - **Decision:** Immediately invoke `syncLearningHistoryAction({})` after saving a profile change.

4. **Windows Desktop Runtime Hardening (5 Fixes)**
   - Keep `tauri.conf.json` `app.windows = []` so `lib.rs` `setup()` is the sole `"main"` window creator (prevents duplicate-label panic) and gate hide-to-tray on `boot_ready` (so error splashes close cleanly).
   - Strip Windows `\\?\` / `\\?\UNC\` verbatim path prefixes via `normalize_host_path()` before passing paths to Node.js/Prisma (prevents `EISDIR: lstat 'C:'`).
   - Stop orphaned `postmaster.pid` processes before starting embedded PostgreSQL, raise PG startup timeout to `30s`, and surface `pgdata/start.log` tails on error.
   - Materialize Windows directory symlinks/junctions in `.next/standalone/.next/node_modules/` during `prepare-desktop-sidecar.mjs`, watch `manifest.json` in `build.rs`, and raise sidecar health timeout to `60s`.
   - Preserve the validated loopback `Host` header (`127.0.0.1:<port>`) on `/api/desktop/session` redirects so WebView2 never drops the host-scoped `dossier_session` cookie.

5. **Bundled Field Theory CLI (`fieldtheory@1.3.22`) & Automatic Once-Daily Sync**
   - **Problem observed:** X Bookmarks sync depended on users separately installing Node.js + running `npm i -g fieldtheory`, which breaks Dossier Desktop's zero-config `.exe`/`.dmg` promise (and on Windows PowerShell, `ft` collides with the built-in `Format-Table` alias). Without `--yes` and `--max-minutes`, an unattended CLI run could also block on interactive prompts or run indefinitely.
   - **Decision:** Bundle pinned `fieldtheory@1.3.22` (MIT-licensed, pure JS/WASM `sql.js` with zero native addons) inside `resources/sidecar/tools/node_modules/fieldtheory/`, pass `DOSSIER_FIELDTHEORY_CLI` from `src-tauri/src/sidecar.rs`, execute `bin/ft.mjs` directly using Dossier's already-bundled portable `node(.exe)` with `["sync", "--no-media", "--yes", "--max-minutes", "3"]` (no shell spawning), and run it automatically once per day via `startNightlyBriefingSchedule()` (with morning catch-up if the PC was asleep at midnight).

### Trade-offs & Revisit Trigger
- **Trade-off:** Making Jev (System 1) the primary email classifier means routine emails get deterministic body-snippet summaries (`summarizeEmailForJev`) rather than LLM-rewritten prose summaries, in exchange for **~30× faster classification** (~1–2s for 60 emails vs. 5+ minutes with local LLMs) and near-zero token cost — while linked `INTERVIEW`/`QUESTION` replies still escalate to System 2 for free-form calendar timestamp (`confirmedAt`) and `questions[]` extraction. Capping initial Gmail sync to 60 messages / 14 days keeps first runs inside Gmail burst quotas, and bundling `fieldtheory@1.3.22` adds ~2–3 MB to the installer for zero-config daily X Bookmark sync.
- **Revisit if:** Users explicitly ask for a multi-month historical Gmail backfill button (which should run as a resumable background `Job` with its own cursor rather than inside the synchronous inbox poll), or if a future `fieldtheory` release introduces native OS binaries requiring platform-specific build matrix handling.

---

## ADR-010: Non-Destructive UI Decluttering & Direct In-App Cold Email Sender for X Hiring Leads

- **Status:** Accepted
- **Context:** As Dossier evolved into a focused desktop Daily Hub + career tracker, two UX gaps stood out:
  1. **Chrome clutter:** Sidebar links for unused workflows (`Startups`, `Agent`), a large persistent `+ New application` button in both the sidebar and Dashboard header, a GitHub repo link, `"Self-hosted"` subtitle, and a desktop `Sign out` button crowded the workspace — while the user explicitly relies on the **Monid-based job search** (`/jobs` + `Settings → Job search`) and **Applications** (`/applications`) tracker.
  2. **Friction acting on X hiring posts:** Hiring posts synced from X Bookmarks frequently include a founder/recruiter email (often obfuscated like `hiring [at] acme.io`), but acting on them required manually scanning `/bookmarks`, copying the email/company/role, switching to `/outreach` or Gmail, drafting a note, and manually attaching a resume PDF.

### Decisions & Rationale

1. **Non-Destructive UI Decluttering (Keep Monid `/jobs` & `/applications`, Hide Clutter)**
   - **Decision:** Trim only navigation/chrome clutter (`Startups`, `Agent`, `Settings → Job agent`, sidebar/header `+ New application`, `RepositoryLink`, `"Self-hosted"`, desktop `Sign out`) without dropping underlying Prisma tables or server routes, while explicitly keeping `Find jobs` (`/jobs`, Monid search), `Settings → Job search`, and `Applications` (`/applications`) visible in the `Jobs` section.
   - **Why:** Removing unused navigation eliminates visual noise and avoids unnecessary per-layout queries (`countAgentQueue()`), while keeping the database schema and Monid/Applications workflows untouched avoids destructive migrations or regressions.

2. **Automatic Hiring-Lead Extraction on `/outreach` (`extractHiringLeads`)**
   - **Decision:** Derive hiring leads purely at read time from `XBookmark` + `ColdEmail` rather than creating a duplicated `HiringLead` database table. Support both standard emails and obfuscated `[at]`/`(at)`/`[dot]` patterns, require hiring intent (`category === "job"` or hiring keywords), and cross-reference `ColdEmail.toEmail` (lowercased) to track `To contact` vs. `Contacted`.
   - **Why:** Single source of truth — any newly synced or re-classified X Bookmark immediately appears on `/outreach`, and any sent/replied `ColdEmail` updates the lead badge without synchronization bugs.

3. **Direct In-App Gmail Sender Modal with Optional Base Resume PDF Attachment**
   - **Decision:** Keep email sending 100% inside Dossier via a modal composer backed by `sendDirectColdEmailAction` + `sendColdEmail(id, { attachBaseResume })` using the connected Gmail account's existing `gmail.send` OAuth scope (rather than `mailto:` links that bounce users to an external mail client with no tracking or PDF attachment). Persist the `ColdEmail` draft *before* invoking Gmail, render `/print/base` on-demand via `renderPdf` when attachment is toggled on, and optionally mark the source `XBookmark` as `DONE` after a successful send.
   - **Why:** Gives 1-click send + resume attachment + automatic outreach tracking in Dossier, while saving the draft first ensures network/Gmail errors never discard the user's message.

### Trade-offs & Revisit Trigger
- **Trade-off:** Enabling **Attach my Base Resume PDF** adds ~1–2s to the send action while headless Edge/Chrome renders `/print/base`, and heuristic company/role inference from tweet text is best-effort (always editable in the modal before sending).
- **Revisit if:** Users want to attach tailored per-application resumes or arbitrary local files in addition to their Base Resume PDF, or schedule delayed cold-email sends / automated follow-up reminders.

---

## ADR-011: Default-All Gmail Sync with Self-Healing Backfill & Direct Base Resume PDF Import

- **Status:** Accepted
- **Context:**
  1. **Silent empty Gmail sync:** On a fresh desktop install with `0` Applications and `0` ColdEmails, `gmailScope` defaulted to `"known"`. Gmail sync succeeded cleanly, fetched up to 60 messages, discarded 100% of them because none matched an existing Application or ColdEmail, advanced `GoogleAccount.historyId` to the mailbox tip, and reported *"Nothing new"*. Even switching `gmailScope` to `"all"` afterward left `historyId` at the tip so recent emails were never backfilled.
  2. **Base Resume PDF import:** Many users already maintain a polished external PDF resume (LaTeX/Overleaf/Figma/Word) and expect an **Import PDF** button right on **Base resume** (`/resume`) — either to use their exact PDF directly for previews, downloads, and Cold Email attachments, or to parse it into their Dossier Profile with AI.

### Decisions & Rationale

1. **Default `gmailScope` to `"all"`, Self-Heal Empty-Account Cursors, and Filter Noise from `/inbox`**
   - **Decision:** Change `gmailScope` default from `"known"` to `"all"`, reset `historyId = null` when users switch `"known"` → `"all"` in `saveGoogleSettings`, automatically fall back to the 14-day `searchMessages` backfill when `scope === "all"` sees `0` new history IDs on an account with `0` stored `EmailMessage` rows, filter `useful: false` noise out of `loadInbox().unmatched`, and fall back to a 7-day window in `refreshEmailDigest()` when the last 36h had no useful mail.
   - **Why:** Makes Gmail sync work immediately out of the box for the Daily Useful Inbox digest and Inbox while keeping noise hidden via Jev System 1, and heals already-connected desktop installs automatically without manual DB resets.

2. **Hybrid Base Resume PDF Import (Filesystem Storage in `DOSSIER_DATA_DIR` + Optional AI Profile Extraction)**
   - **Decision:** Store an uploaded Base Resume PDF on disk at `<DOSSIER_DATA_DIR>/base-resume.pdf` (validated via `%PDF-` magic header, max 5 MB) with install-local metadata keys (`baseResumeMode`, `uploadedBaseResumeName`, `uploadedBaseResumeAt`) in `Setting` (zero Prisma migration). Expose `/api/resume/pdf` (`GET` inline preview, `POST` upload, `DELETE` remove), unify `/api/pdf?doc=base` and `sendColdEmail` through `resolveBaseResumePdf()`, and give users a single **Import PDF** dialog on `/resume` supporting both **Use PDF directly** and **Extract into Profile (AI)** (reusing `/api/profile/import`).
   - **Why:** Preserves pixel-perfect user-designed PDFs (and eliminates Playwright render latency when attaching Base Resume to Cold Emails), keeps large binary blobs out of PostgreSQL and JSON exports (`INSTALL_SETTINGS`), respects Dossier's strict CSP (`default-src 'self'`, `object-src 'none'`) by previewing via same-origin `<iframe>`, and still lets users switch back to or populate their profile-built themed resume at any time.

### Trade-offs & Revisit Trigger
- **Trade-off:** Because `<DOSSIER_DATA_DIR>/base-resume.pdf` is stored on disk (like backups) and excluded from JSON data exports, moving to a new machine requires re-uploading the PDF (while Profile/Applications/Themes still export/import in JSON).
- **Revisit if:** Users want to manage multiple named Base Resume PDFs (e.g., Backend vs. Full-Stack variants) and pick which PDF variant to attach per cold email.

---

## ADR-012: Unified Sync Date/Range Selection & Categorized, Filterable Inbox UX

- **Status:** Accepted
- **Context:**
  1. **Hardcoded lookback windows across syncs:** Previously, GitHub Work (`7d`), Chrome Learning (`168h`), Gmail first backfill (`14d` / `historyId` thereafter), and X Bookmarks (last `250` JSONL lines) each used fixed, unchangeable lookbacks. Users wanting to pull last month's emails, inspect a specific sprint's GitHub commits, or check yesterday's Chrome study history had no way to pick a timeframe or custom date range.
  2. **Inbox legibility & unlinked-email clutter:** Once `gmailScope = "all"` became the default (ADR-011), `/inbox` began showing useful general emails (`important`, `personal`, `finance`, `security`) alongside job replies. Showing a permanent `Choose application… + Link + Not job-related` form under every unlinked email cluttered non-job emails (and confused users with 0 tracked applications), while emails lacked visible category tags, category filter tabs, search, and sort controls.

### Decisions & Rationale

1. **Single Shared Range Contract (`src/lib/sync-range.ts`) + Reusable `SyncRangePicker` Across Every Sync**
   - **Decision:** Introduce one Zod-validated `SyncRangeInput` (`1d`, `3d`, `7d`, `14d`, `30d`, `60d`, `90d`, or `custom` `fromDate`/`toDate`, clamped to 90 days) and a single `resolveSyncWindow()` helper shared by Gmail, GitHub, Chrome Learning, X Bookmarks, and Dashboard Morning Briefing syncs, paired with a compact reusable `SyncRangePicker` placed next to every sync trigger in the app.
   - **Why:** Prevents drift in date boundary math (such as Gmail's exclusive `before:` operator needing `+1 day`, reversed custom dates, or Chrome's WebKit microsecond epoch conversion), keeps background automated polling fast and incremental (`isExplicit === false`), and gives users one consistent mental model across every page.

2. **Categorized, Filterable, Sortable Inbox with Progressive-Disclosure Application Linking**
   - **Decision:** Normalize and render visible category tags (`Job / Application`, `Cold Outreach`, `Important`, `Personal`, `Finance`, `Security`, `Inbox`, `Noise / Promo`) + reply-kind badges (`Interview`, `Offer`, `Question`, etc.) on every email card; add category filter tabs (including an inspectable `Filtered noise` tab backed by `loadInbox().noise`), search, multi-account filter, and sort selector (`Newest`, `Oldest`, `Category`, `Sender A–Z`); and tuck `Choose application… + Link` behind a collapsible `Link to app` toggle (hidden when no applications exist) while adding inline body expand (`Show email`), `Mark done`, and `Hide`.
   - **Why:** Makes the `gmailScope = "all"` inbox immediately scannable by intent, gives transparency into what Jev System 1 auto-filtered as noise, and keeps job-application thread linking one click away without visually polluting everyday emails.

### Trade-offs & Revisit Trigger
- **Trade-off:** Explicit manual Gmail range syncs cap fetched message IDs at `120` per pass (and clamp max lookback to `90` days) to stay safely inside Gmail's per-user quota and avoid long blocking server actions; custom historical ranges also leave the live `historyId` cursor unchanged when an upper bound (`toDate`) is set so background polling continues uninterrupted.
- **Revisit if:** Users want persisted per-page default sync ranges across reloads (e.g., saving preferred lookback in `localStorage` or `Setting`) or bulk multi-select actions (`Mark all read` / `Dismiss selected`) in `/inbox`.

---

## ADR-013: In-App Encrypted Monid API Key Storage (Replacing Env-Only Setup)

- **Status:** Accepted
- **Context:** Unlike JSearch, Adzuna, Jev, and AI provider keys — which users paste directly inside Settings and Dossier encrypts in PostgreSQL — Monid job search previously required editing `MONID_API_KEY` in a `.env` file and restarting the server. In **Dossier Desktop** (where users launch a bundled `.exe`/`.dmg` with no `.env` file in sight), env-only configuration creates major setup friction and breaks the zero-CLI desktop experience.

### Decisions & Rationale

1. **Store `monidKeyEnc` Encrypted in `Setting` Using Purpose-Scoped `JOB_SOURCE_KEY` (with `MONID_API_KEY` Env Fallback)**
   - **Decision:** Add `monidKeyEnc` to `settingsSchema` (`src/lib/settings.ts`), reuse `keyOf(saved.monidKeyEnc, source.MONID_API_KEY)` in `resolveJobSearchConfig()`, route `withMonid()` (`src/lib/monid-jobs.ts`) through `loadJobSearchConfig()`, protect `monidKeyEnc` via `SECRET_SETTINGS` in `data-export.ts`/`data-import.ts`, and never return the plaintext key in `jobSearchView()` (`keyState` only).
   - **Why:** Reuses Dossier's existing AES-256-GCM authenticated encryption and key-isolation model (`JOB_SOURCE_KEY` HKDF subkey, so a key saved for job sources cannot be decrypted by other subsystems), requires zero Prisma schema migrations, takes effect immediately with no app restart, and preserves backward compatibility for self-hosted/Docker users who already set `MONID_API_KEY` in `.env`.

2. **Dual In-App Entry Points (`Settings → Job search` + Inline Setup Card on `/jobs`)**
   - **Decision:** Expose the encrypted password `KeyField` (with explicit **Save key**, **Remove saved key**, and **Test connection**) under **Settings → Job search → Monid**, *and* render an inline **Add your Monid API key** card directly at the top of **Find jobs (`/jobs`)** whenever Monid is selected without a key.
   - **Why:** Users typically discover they need a Monid key the moment they open **Find jobs**; letting them paste and save it right there eliminates extra navigation while **Settings → Job search** remains the single place to rotate, clear, or test the key later.

### Trade-offs & Revisit Trigger
- **Trade-off:** Showing an explicit **Save key** button alongside blur/Enter auto-save in `KeyField` slightly expands the input row while typing, in exchange for unambiguous confirmation for desktop users who expect a clickable Save button.
- **Revisit if:** Monid introduces OAuth or workspace-scoped tokens requiring expiry/refresh metadata alongside the key.

---

## ADR-014: Graceful Partial-Channel Monid Quotes & Profile/Resume Skill Keyword Fallback

- **Status:** Accepted
- **Context:**
  1. **Single-channel schema drift blocking all job search channels:** `inspectPlans()` previously required `runs.every(r => r.quotedCostUsd !== null)` for `quote.ready`. When upstream `anyapi /twitter.search` (**X**) failed endpoint schema/route verification, all 7 remaining healthy channels (LinkedIn, Indeed, Company careers, Greenhouse, Lever, Ashby, Job portal) were blocked from starting — and Settings → **Test connection** also failed.
  2. **Blank-keyword search friction:** Users often want to search jobs matching their own skills right away without re-typing their stack every time, especially after already importing their resume or filling out their Profile.

### Decisions & Rationale

1. **Skip Unavailable Monid Channels Instead of Failing the Whole Batch**
   - **Decision:** Keep strict per-channel `quotedPrice()` schema/route verification (never weakening cost or pagination safety on a drifted endpoint), but set `ready = availableRuns.length > 0 && quotedCostUsd <= MONID_MAX_BATCH_QUOTE_USD`. Surface the skipped channel clearly in the quote panel, send only verified available `sources` on approval, and skip any channel whose live re-check fails in `searchMonidJobs()` at `$0` cost without invoking `monid_run`.
   - **Why:** Isolates upstream provider churn (e.g., X API route/schema changes) to that single channel while keeping LinkedIn, Indeed, and ATS/careers search immediately usable and maintaining the `$0.05` batch cap and explicit-approval invariants.

2. **Deterministic Profile & Base Resume PDF Skill Fallback for Blank Keywords**
   - **Decision:** Introduce pure `buildProfileJobKeywords()` + `extractSkillsFromResumeText()` and server loader `loadProfileJobKeywords()` that derive concise search keywords from `prisma.skill` (+ `latestRole` when present), falling back to reading the `Skills` section from `<DOSSIER_DATA_DIR>/base-resume.pdf` via `unpdf` if Profile skills are empty. Wire into both `MonidJobsScreen` / `getMonidQuote` and `profileSearch()`.
   - **Why:** Works instantly at `$0` AI cost, supports both structured Profile users and users who imported a Base Resume PDF directly (ADR-011), and still shows the exact derived keywords in the quote box before any search runs.

### Trade-offs & Revisit Trigger
- **Trade-off:** Regex/heading-based skill extraction from raw PDF text is heuristic (works best on standard `Skills` / `Technical Skills` sections) and caps the combined query to 3–4 top skills so job-board queries stay high-recall instead of over-constrained.
- **Revisit if:** Monid stabilizes a replacement X search endpoint/route (in which case we can update the `x` plan in `plansFor()`) or users want interactive skill-chip selection on `/jobs` to toggle individual profile skills into the query.

---

## ADR-015: Align Monid X Search (`anyapi /twitter.search`) to Cursorless `lynx` Single-Page Contract

- **Status:** Accepted
- **Context:** Live `monid_inspect` verification showed that AnyAPI migrated `/twitter.search` from multi-page `limit` + `requireSinglePage` (`PER_RESULT`) to flat `PER_CALL` cursor pagination accepting only `query`, `route`, `queryType`, and `cursor`. Because `plansFor()` still sent `limit` and `requireSinglePage` (and hardcoded the lower-uptime, loosely-matching `badger` route at `$0.0021/call`), Dossier's strict pre-flight input check in `quotedPrice()` rejected X on every quote. Additionally, without a `limit` input parameter, a valid single page from AnyAPI can contain ~20 tweets, which exceeded `providerOutputSchema`'s strict `.max(10)` cap in `monid-x-posts.ts`.

### Decisions & Rationale

1. **Drop Removed Pagination Parameters & Switch X Route to `lynx`**
   - **Decision:** Update the `x` plan in `plansFor()` (`src/lib/monid-jobs.ts`) to send `{ query, route: "lynx", queryType: "Latest" }` (omitting `cursor`, `limit`, and `requireSinglePage`) and tighten `runPlan()` to enforce `billedUnits <= 1` for X.
   - **Why:** Matches AnyAPI's live schema so `quotedPrice()` verifies cleanly, guarantees single-page billing at flat `PER_CALL` cost (`$0.00048/call` vs `$0.0021/call` on `badger`), raises route uptime (`97.2%` vs `76.1%`), and avoids `badger`'s partial-keyword noise.

2. **Bound Valid Single-Page X Responses to `MONID_RESULTS_PER_SOURCE` After Validation**
   - **Decision:** Raise `providerOutputSchema`'s page-size ceiling in `src/lib/monid-x-posts.ts` to `MONID_X_MAX_PAGE_ITEMS = 50` (still rejecting wildly over-limit payloads and malformed/off-source records) and `.slice(0, MONID_RESULTS_PER_SOURCE)` (`10`) after deduplicating by tweet ID.
   - **Why:** Prevents valid ~20-tweet cursorless pages from failing normalization while preserving Dossier's 10-result-per-channel UI and review budget.

### Trade-offs & Revisit Trigger
- **Trade-off:** Slicing a ~20-tweet page to 10 items discards the older half of the already-paid page in exchange for consistent per-channel review volume across all 8 sources.
- **Revisit if:** Users want to inspect all ~20 posts returned in the single X page (or explicitly request a second page via `cursor`).

---

## ADR-016: Almanac Rebrand, Repository Redirects & Zero-Migration Storage Compatibility

- **Status:** Accepted
- **Context:** As the desktop app expanded beyond pure job-application tracking into a personal daily hub (Morning Briefing, Gmail digest, GitHub work log, Chrome learning, X bookmarks, and Monid job search), the user chose **Almanac** as the product name and requested that all repository, release, documentation, and privacy links redirect to their repository (`https://github.com/Arya-shivam/dossier`).
- **Engineering Risk:** A naive global find-and-replace of `"dossier"` would silently break existing desktop installations: changing Tauri's `identifier` (`me.aien.dossier`) changes `%APPDATA%` (stranding the embedded PostgreSQL cluster, `data-dir/base-resume.pdf`, and `desktop.secret`), changing HKDF info strings (`"dossier ..."`) invalidates every encrypted API key and OAuth token in `Setting`, and changing `format: "dossier-export"` breaks JSON backup/theme imports.

### Decisions & Rationale

1. **Decouple Presentation Identity (`Almanac`) from Internal Storage/Crypto Identifiers (`me.aien.dossier` / `DOSSIER_*`)**
   - **Decision:** Rebrand all user-facing surfaces — Next.js metadata & pages, sidebar & About section, OAuth/MCP user copy, Tauri `productName` (`"Almanac"`), window title, splash screen, system tray menu, editorial serif `"A"` `BrandMark` SVG, and regenerated raster app icons (`apple-icon.png`, `src-tauri/icons/*.png`, `icon.ico`, `icon.icns`) — while deliberately keeping `tauri.conf.json` `identifier: "me.aien.dossier"`, `DOSSIER_*` env vars, cookie/DB names, HKDF salt/info strings, and `dossier-export` format keys unchanged.
   - **Why:** Gives a complete visual and product rebrand with **zero data loss, zero re-authentication, and zero DB/key re-encryption** for existing installs.

2. **Centralize Repository & Docs Redirects in `src/lib/releases.ts` and Surface Them in Sidebar & Settings → About**
   - **Decision:** Point `RELEASES_REPOSITORY`, `REPOSITORY_URL`, `UPGRADE_GUIDE_URL`, and `PRIVACY_GUIDE_URL` in `src/lib/releases.ts` to `https://github.com/Arya-shivam/dossier`, re-expose `<RepositoryLink />` in the app sidebar footer, add explicit clickable repository links in Settings → About and Settings → Claude connector, and update `README.md` (preserving AGPL-3.0 upstream attribution to `AienTech/dossier`).
   - **Why:** Single source of truth for release checks, update notices, privacy links, and GitHub redirects so future forks or domain moves only require editing one file.

### Trade-offs & Revisit Trigger
- **Trade-off:** The dev Cargo binary remains `dossier-desktop.exe` (while NSIS/MSI/DMG installers and the window/tray display **Almanac**), and `%APPDATA%\me.aien.dossier` still carries the legacy folder name on disk.
- **Revisit if:** Publishing a clean-slate v2.0 installer that includes a one-time directory/key migrator from `%APPDATA%\me.aien.dossier` to `%APPDATA%\com.aryashivam.almanac`.

---

## ADR-017: ScrapeCreators X Search Migration, Universal 24-Hour Job Filtering & Compressed `View details` Dropdown Cards

- **Status:** Accepted (supersedes ADR-015 for X provider selection)
- **Context:**
  1. **Upstream X endpoint failure:** `anyapi /twitter.search` rotated out `lynx` (replaced with `bison`, `jackal`, `capybara`) and returned live HTTP 400 (`source_unknown`) and HTTP 502 (`all_providers_failed`). Alternative Monid X providers also failed live (`tikhub` HTTP 429 rate-limit, `everyinfra` HTTP 503 upstream error).
  2. **Stale postings & 24-hour focus:** Job seekers reviewing high-velocity hiring posts and boards only wanted fresh postings from the **last 24 hours**, rather than multi-day or multi-week results.
  3. **Full-length card clutter:** Every result card on `/jobs` (`MonidJobsScreen`) rendered its full evidence blockquote, destination list, and editable `RoleReview` form expanded by default, creating a wall of text that made scanning 10–40 jobs slow.

### Decisions & Rationale

1. **Migrate X Channel to `scrapecreators /twitter/search-posts` (`queryParams`) with Compact Query Builder**
   - **Decision:** Switch the `x` plan in `src/lib/monid-jobs.ts` to `provider: "scrapecreators"`, `endpoint: "/twitter/search-posts"`, `queryParams: { query: buildXSearchQuery(...) }` (flat `$0.00188/call` `PER_CALL`, zero rotating route matrix). Add `queryParams` validation/dispatch to `quotedPrice()`/`runPlan()`, up to 3 billing finalization polls on `COMPLETED` runs whose cost settles asynchronously, and full ScrapeCreators response normalization in `src/lib/monid-x-posts.ts` (preserving legacy format compatibility).
   - **Why:** Verified live with HTTP 200 and fresh last-24h hiring tweets. Compacting long skill strings to <=4 terms and replacing X-only `-filter:replies` with Google-indexed `after:YYYY-MM-DD` yields high recall without provider-side 4xx/5xx failures.

2. **Enforce 24-Hour-Only Filtering Both Upstream and Post-Fetch**
   - **Decision:** Pass native 24-hour upstream parameters on all 8 channels (`after:YYYY-MM-DD` on X, `postedLimit: "24h"` on LinkedIn and Indeed, `freshness: "last_24_hours"` on `context.dev /web/search`), strictly drop any dated posting older than 24h in `searchMonidJobs()` (`isWithinLast24Hours`) and `MonidJobsScreen` (`withinLast24hOrIndexed`), and replace the multi-day recency filter chips with a clear `Last 24 hours only` badge.
   - **Why:** Pushing the 24h constraint upstream avoids wasting paid result slots (`maxItems: 10`) on stale listings, while the post-fetch/UI guard catches any provider that returns an older timestamp. Undated results from `context.dev` are kept because their freshness is already bounded upstream via `freshness: "last_24_hours"`.

3. **Compress Job Results into Scannable Rows with a Stateful `View details` Dropdown**
   - **Decision:** Switch `MonidJobsScreen` from a 2-column grid of expanded full-height cards to a compact vertical list where each card shows source, freshness, title, company/location/author, a 1-line preview, quick `Source`/`Apply` links, and a `View details` / `Hide details` toggle. Lift `DraftRole[]` state into `PostReview` so expanding, editing, collapsing, or switching `Review source` never loses unsaved edits or save confirmations.
   - **Why:** Lets users scan dozens of 24-hour postings rapidly while preserving Almanac's human-in-the-loop evidence review and explicit per-role save flow inside the expandable dropdown.

### Trade-offs & Revisit Trigger
- **Trade-off:** ScrapeCreators `/twitter/search-posts` costs `$0.00188/call` (up from AnyAPI's `$0.00048/call`, bringing a full 8-channel batch to `$0.02466` — still well under the `$0.05` safety cap) and relies on Google-indexed X posts (`after:YYYY-MM-DD`, day-granularity upstream with exact 24h post-fetch filtering).
- **Revisit if:** Users request toggling back to 3-day or 7-day search windows on `/jobs`, or if ScrapeCreators adds sub-day timestamp query parameters.

---

## ADR-018: Sunlit Meadow Wallpaper, Bright Frosted Glass UI, Clipped Scroll Shell & From-Zero Micro-Interactions

- **Status:** Accepted
- **Context:** After adding dashboard/screen data-visualization strips, the user supplied a sunlit impressionist oil painting (`Bg1.jpg` → `public/bg-meadow.jpg`) to serve as Almanac's ambient background with a frosted **glass UI** layered over it. Live desktop inspection revealed four concrete UX/engineering issues:
  1. **Zero blur in Chromium / Edge WebView2:** Declaring standard `backdrop-filter` *before* `-webkit-backdrop-filter` caused Tailwind v4's LightningCSS optimizer to drop standard `backdrop-filter` from the compiled CSS bundle, leaving Windows Edge WebView2 with `0px` blur and low contrast over dark foliage.
  2. **Misaligned grid rails & vertical dead space:** `Strip` in `overviews.tsx` applied `PAGE_CONTAINER_CLASS` inside `Dashboard`'s own `PAGE_CONTAINER_CLASS` (and `cn()` does not merge Tailwind padding classes), indenting the top KPI row inward, while `NeedsYou` beside `Calendar` left a large empty gap above `BriefingPanels`.
  3. **Cards scrolling behind `PageBar` / sidebar:** Because the window itself scrolled while `PageBar` was `position: sticky` over a transparent `.almanac-main`, scrolling cards slid visibly underneath the translucent Good Morning bar and sidebar gap.
  4. **Static page loads:** Route transitions lacked immediate frosted shimmer skeletons and charts/KPIs appeared statically instead of animating from zero.

### Decisions & Rationale

1. **Bright Frosted Glass + Mandatory `-webkit-backdrop-filter` Before `backdrop-filter` (`globals.css`)**
   - **Decision:** Always declare `-webkit-backdrop-filter` **before** unprefixed `backdrop-filter` in CSS so LightningCSS emits both declarations in production chunks. Raise frosted glass surfaces to luminous bright glass (`48%–52%` light / `52%–56%` dark) with real optical frosting (`blur(26px–34px) saturate(185%–195%) brightness(1.06)`), subtle outer hairlines (`0 0 0 0.5px rgb(10 28 18 / 0.08)`), deep botanical ink (`#07120c`, `#1e3328`), and darker `--color-mint-text` (`light-dark(#046c4e, #3cd9b3)`), while keeping the meadow wallpaper veil `transparent` in light mode.
   - **Why:** Restores genuine GPU backdrop blur in Windows WebView2 and ensures WCAG-grade readability over both bright clouds and dark tree shadows without adding a flat milky overlay over the painting.

2. **Viewport-Locked Shell + Clipped `.almanac-scroll-body` + Unified Grid Rail (`globals.css`, `page-header.tsx`, `dashboard.tsx`, `overviews.tsx`, all `(app)/` screens)**
   - **Decision:** Lock `.almanac-shell` to `height: 100dvh; overflow: hidden;` on `@media screen` (reset in `@media print`) and extend `PageHeader` to accept `children` rendered inside `.almanac-scroll-body` (`min-h-0 flex-1 overflow-y-auto scrollbar-subtle`, `margin-top: 12px` in glass mode) strictly below a pinned `shrink-0` `PageBar`. Align `.almanac-pagebar-wrap` and all screen containers to the same `PAGE_CONTAINER_CLASS` (`max-w-[1440px] px-4 sm:px-6 lg:px-8`), add `inset={false}` to `Strip` for `DashboardOverview` (preventing double horizontal padding), and stack `NeedsYou` + `BriefingPanels` in the left column beside sticky `Calendar` on the Dashboard.
   - **Why:** Guarantees scrolled cards clip cleanly below the Good Morning / page bar and never overlap behind the navbar or header, eliminates random horizontal/vertical gaps, and preserves zero horizontal shift across tab/route switches.

3. **Immediate Frosted Shimmer Skeletons & From-Zero Chart/KPI Micro-Interactions (`screen-skeleton.tsx`, `overviews.tsx`, `animated-number.tsx`, `charts.tsx`, `activity-chart.tsx`, `funnel-chart.tsx`, `morning-briefing.tsx`)**
   - **Decision:** Remove the 150ms skeleton entry delay, style route `loading.tsx` and `<Suspense fallback={<OverviewSkeleton />}>` blocks with `.almanac-shimmer` frosted light-sweep gradients matching the exact pinned-bar + grid geometry, and animate KPI numbers (`AnimatedNumber`), rising bars (`.almanac-bar-rise`), expanding horizontal/funnel bars (`.almanac-bar-expand`), sweeping progress rings (`.almanac-ring-draw`), and heatstrips (`.almanac-heat-pop`) starting from zero under `prefers-reduced-motion: no-preference`.
   - **Why:** Makes page loads feel immediate, responsive, and tactile while staying 100% SSR-safe and respectful of reduced-motion preferences.

4. **Strict Screen-Only & Shell-Scoped Isolation + Sidebar `Glass / Solid` Toggle**
   - **Decision:** Mount `.almanac-wallpaper` only in `(app)/layout.tsx` and `login/page.tsx` (never `/print/*`), wrap all glass and viewport-lock overrides inside `@media screen` (with explicit `@media print` resets), support `@media (prefers-reduced-transparency: reduce)`, and keep the cookie-persisted `SurfaceToggle` (`dossier_surface = "glass" | "solid"`, defaulting to `"glass"`) in the sidebar.
   - **Why:** Guarantees zero regression on PDF export (`/print/base`, `/print/[doc]/[id]`), zero SSR flash, OS accessibility compliance, and an instant one-click toggle to solid monochrome mode.

### Trade-offs & Revisit Trigger
- **Trade-off:** Multi-layer `backdrop-filter` blur adds modest GPU compositing cost on large scrolling pages compared to flat opaque surfaces, viewport-locked scrolling requires every `(app)/` screen to wrap its body in `<PageHeader>{body}</PageHeader>` (or `.almanac-scroll-body`), and bundling `public/bg-meadow.jpg` adds ~430 KB to the desktop sidecar.
- **Revisit if:** Users want a wallpaper picker in Settings (multiple curated backgrounds or custom local wallpaper upload stored in `<DOSSIER_DATA_DIR>`).

---

## ADR-019: Native In-App Auto-Updater, Authenticated Loopback Control Bridge & Safe Pre-Install Teardown

- **Status:** Accepted (extends ADR-005 & ADR-008)
- **Context:** Before installing Almanac Desktop as a permanent Windows `.exe`, both the maintainer and end users need seamless in-app updates without manually uninstalling/reinstalling on every release. Pushing a new release must automatically highlight an **Update** button with a notification dot inside the app and allow one-click in-place upgrading. Two Option C desktop constraints complicate naïve Tauri updater setups:
  1. **WebView origin & strict CSP:** The main window navigates to `http://127.0.0.1:<app_port>` with `withGlobalTauri: false` and `connect-src 'self'`. Opening Tauri IPC to remote loopback URLs would weaken `ADR-005` and collide with WebView2 CSP (`http://ipc.localhost`).
  2. **Windows binary file locks & PostgreSQL WAL integrity:** Because Almanac supervises bundled `resources/sidecar/bin/node.exe` and embedded PostgreSQL (`postgres.exe`), invoking an NSIS upgrade while those child processes are alive causes Windows file-lock failures or unclean database shutdowns.

### Decisions & Rationale

1. **Authenticated Ephemeral Loopback Control Bridge (`src-tauri/src/control.rs` ↔ `/api/desktop/update`)**
   - **Decision:** Keep `withGlobalTauri: false` and `connect-src 'self'` completely intact. Tauri binds an ephemeral loopback-only listener (`127.0.0.1:0`) authenticated by a per-boot 256-bit OS-CSPRNG bearer token (`DOSSIER_DESKTOP_CONTROL_PORT` / `DOSSIER_DESKTOP_CONTROL_TOKEN`) injected into the Next.js sidecar environment. The session-protected `/api/desktop/update` route proxies status, manual checks, and install triggers over localhost.
   - **Why:** Preserves defense-in-depth security (both HttpOnly JWE cookie AND constant-time 256-bit bearer token required), adds zero frontend Tauri SDK bundle bloat, and makes updater UI 100% testable with standard HTTP mocks.

2. **Signed `tauri-plugin-updater` Primary Path + Anti-Downgrade GitHub Releases Fallback (`src-tauri/src/updater.rs`)**
   - **Decision:** Configure `tauri-plugin-updater` (`bundle.createUpdaterArtifacts: true`, Ed25519 minisign `pubkey`, `endpoints: ["https://github.com/Arya-shivam/dossier/releases/latest/download/latest.json"]`, Windows `installMode: "passive"`). Run a quiet background check 12 seconds after boot and every 4 hours thereafter, plus manual triggers from the Sidebar Update Dialog and System Tray (**Check for Updates…**). If `latest.json` returns 404 (unsigned beta release before `TAURI_SIGNING_PRIVATE_KEY` is configured), fall back to `api.github.com/repos/Arya-shivam/dossier/releases/latest` and strictly allow installer assets hosted under `https://github.com/Arya-shivam/dossier/releases/download/`. If `latest.json` is present and fails Ed25519 signature verification, refuse to downgrade and surface the verification error.
   - **Why:** Delivers cryptographic Ed25519 supply-chain verification by default while still functioning out-of-the-box for unsigned releases without risking downgrade attacks.

3. **Two-Phase Download-Then-Teardown Windows Upgrade Choreography**
   - **Decision:** Always download and verify the update *while Almanac stays live*. Only after download + signature verification succeed does Rust broadcast `status: "installing"`, wait `500ms` so the UI displays a calm restart banner, run `stop_managed_runtime()` (`sidecar.stop()` → `pg_ctl stop -m fast`), and launch the passive NSIS installer (`/P /R` on fallback) before calling `app.exit(0)`.
   - **Why:** Failed downloads or offline hiccups never interrupt the user's running workspace, while successful upgrades guarantee zero locked binaries, zero PostgreSQL WAL corruption, and 100% preservation of `%APPDATA%\me.aien.dossier\pgdata`.

4. **Highlighted Sidebar Update Button with Animated Notification Dot (`src/app/(app)/update-button.tsx`) & Automated Live Releases**
   - **Decision:** Add `DesktopUpdateButton` to the desktop sidebar footer (matching `SurfaceToggle`/`ThemeToggle` geometry with zero layout shift) that highlights with a frosted accent ring, animated emerald notification dot (visible in both expanded and collapsed sidebar states), and version pill (`vX.Y.Z`) whenever a newer release exists. Clicking opens a frosted glass Radix Dialog with release notes, verification badge, live progress bar, and one-click **Update & Restart**. Update `.github/workflows/desktop-release.yml` to publish live releases (`releaseDraft: false`), conditionally sign updater artifacts when `TAURI_SIGNING_PRIVATE_KEY` is present, and provide `scripts/bump-version.mjs` (`npm run desktop:version`) + `scripts/build-desktop.mjs` (`npm run desktop:build`).

### Trade-offs & Revisit Trigger
- **Trade-off:** While `TAURI_SIGNING_PRIVATE_KEY` secures in-app updater verification at `$0/month`, Windows SmartScreen may still prompt once on first install until an Authenticode / Azure Trusted Signing certificate is added (ADR-008). Additionally, the unsigned GitHub Releases fallback path on macOS opens the release page rather than self-replacing `.app` bundles (signed `latest.json` handles macOS self-updates automatically).
- **Revisit if:** Adding release channels (`stable` vs `beta` prerelease opt-in in Settings → About) or Windows Authenticode code signing.

---

## ADR-020: 1-Click Native WebView2 X Session Capture for Automatic Bookmark Sync

- **Status:** Accepted
- **Context:** Live Windows verification of Field Theory (`fieldtheory@1.3.22`) bookmark syncing uncovered two OS-level Chrome blockers and four Almanac bugs:
  1. **Windows Chrome cookie lock & App-Bound Encryption (`v20`):** While Chrome is open on Windows, Chrome holds an exclusive `EBUSY` lock on `Network\Cookies`. Even when Chrome is closed, Chrome 127+ encrypts cookies with `app_bound_encrypted_key` (`v20`), which only Chrome's privileged SYSTEM service (`GoogleChromeElevationService`) can decrypt — breaking `fieldtheory`'s automatic Chrome cookie extractor (`v10`-only).
  2. **Silent failure masking & JSONL parsing bugs in `src/lib/bookmarks/sync.ts`:** Failed CLI runs (`cliRan: false`) were silently swallowed whenever a stale `bookmarks.jsonl` already existed; `parseFieldTheoryLine()` missed `postedAt`/`syncedAt` (Field Theory GraphQL sets `bookmarkedAt: null`), stamping all imported bookmarks with `new Date()`; and `.slice(-250)` took the oldest items from newest-first JSONL files.

### Decisions & Rationale

1. **Native Tauri WebView2 `Connect X` Flow (`src-tauri/src/x_auth.rs`, `control.rs`, `desktop-x-auth.ts`, `/api/desktop/x-auth`, `ConnectXButton`)**
   - **Decision:** Reuse the authenticated loopback control bridge (ADR-019) to expose `/x-auth/*` routes. Clicking **Connect X** opens a native Tauri WebView2 window directly to `https://x.com/i/flow/login`. Once X redirects off login/SSO routes with both `ct0` and `auth_token` cookies present, Rust captures them natively via `WebviewWindow::cookies_for_url` (which reads `HttpOnly` cookies cleanly), closes the login window, and hands them once over `127.0.0.1` to Next.js for AES-256-GCM storage (`xCookieCt0Enc`, `xCookieAuthTokenEnc`, excluded from data exports). Raw cookies never reach the React client.
   - **Why:** Eliminates both Windows Chrome `EBUSY`/App-Bound failures and manual DevTools cookie pasting. Because WebView2 persists the X session across windows, `syncXBookmarks()` can also silently refresh rotated cookies via `GET /x-auth/cookies` (zero popup) and automatically retry once on auth expiry.

2. **Fix GraphQL Timestamp Parsing, Newest-First Selection & Visible CLI Warnings (`src/lib/bookmarks/sync.ts`)**
   - **Decision:** Fall back to `postedAt`/`syncedAt` in `parseFieldTheoryLine()`, sort newest-first in `selectBookmarksForSync()` before slicing `250`/`500`, forward non-`Default` Chrome profiles via `--chrome-profile-directory` when cookies aren't saved, redact `--cookies` tokens from all error output, and surface `cliWarning` in sync toasts, `/bookmarks`, `DailyDigest.meta`, and `nightlyLastProblem`.
   - **Why:** Ensures bookmark dates and weekly counts are accurate, newest bookmarks are never dropped past 250 items, and sync failures are never masked as a green sync.

### Trade-offs & Revisit Trigger
- **Trade-off:** Requires one initial sign-in inside Almanac's native X window on Windows (since Chrome's OS-level v20 App-Bound Encryption intentionally blocks external cookie readers). Manual `ct0`/`auth_token` paste remains available under an **Advanced** disclosure for non-desktop installs.
- **Revisit if:** X lowers free-tier OAuth v2 API bookmark read limits/pricing enough to use standard OAuth without a developer subscription.









