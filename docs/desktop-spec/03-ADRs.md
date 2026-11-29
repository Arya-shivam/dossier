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
Open OAuth flows in the **system browser** returning to loopback `127.0.0.1:34821`, retain BYO OAuth credentials in Settings for v1, and plan IMAP/SMTP as the zero-audit mass-market upgrade.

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
