# Dossier Desktop (Option C) — Architecture & Engineering Specification

> **Status:** Accepted & Implemented (v1.0)
> **Architecture:** Tauri v2 Native Shell + Embedded PostgreSQL + Next.js Standalone Sidecar + System Browser PDF Engine
> **Target Platforms:** Windows 10/11 (x64), macOS 13+ (Apple Silicon & Intel), Linux (AppImage / `.deb` — secondary)
> **License:** AGPL-3.0-only (preserved across desktop distribution; see [ADR-008](./03-ADRs.md#adr-008-build-distribution-signing--agpl-30-compliance))

---

## 1. Executive Summary

Dossier was originally engineered as a **self-hosted Docker web application** (`Next.js 16` + `PostgreSQL` + `Playwright Chromium`). That architecture is ideal for developers running a home server or VPS, but it creates a steep barrier for everyday job seekers:

- They must install Docker Desktop (1.5–4 GB RAM overhead) or rent a VPS (\$4–\$10/month).
- They must manually generate `DOSSIER_SECRET`, hash `DOSSIER_PASSWORD` with `argon2id`, edit `.env` files, and expose HTTPS ports.
- Any maintainer hosting a public multi-user SaaS instance must pay for servers, manage backups, handle GDPR/privacy liability for sensitive career/email data, and navigate Google's CASA Tier-2 security audit for Gmail OAuth scopes.

**Option C (Tauri v2 Desktop App)** solves both the **end-user friction problem** and the **\$0/month public distribution problem** without requiring a costly rewrite of Dossier's TypeScript/React codebase:

| Goal | Self-Hosted Docker | Public Cloud SaaS | Option C: Tauri v2 Desktop |
| --- | --- | --- | --- |
| End-user installation | Install Docker + CLI + `.env` | Sign up in browser | **Double-click `.exe` / `.dmg`** |
| Monthly server cost for maintainer | \$0 (user's VPS) | \$20–\$200+/mo + DB + Ops | **\$0/month** (GitHub Releases) |
| Data privacy | User's server | Stored on maintainer's DB | **100% local on user's machine** |
| Background crons (Gmail sync, briefings, backups) | Needs always-on server | Server cron | **System tray daemon while PC is on** |
| Codebase rewrite required | None | Multi-tenant refactor | **Zero business-logic rewrite (~5% shell)** |
| Desktop memory footprint (idle) | 1.5–4 GB (Docker VM) | N/A | **~160–240 MB total** |
| Installer size | ~1.2 GB Docker image | N/A | **~45–65 MB** (vs ~350+ MB Electron + Chromium) |

---

## 2. Why Tauri v2 Makes Dossier Easier to Use & Maintain

### Easier for End Users
1. **Zero-Config First Run:** Double-click the installer, launch Dossier, and land straight on the dashboard. No Docker, no terminal, no `.env`, no password hashing scripts, no PostgreSQL setup.
2. **Native OS Integration:** Runs in a crisp native window with a **System Tray icon** (`Open Dossier`, `Quit`). Closing the window minimizes to the tray so Dossier's 6 in-process background schedulers (Gmail inbox sync, nightly 3:00 AM JSON backups, daily job agent, midnight briefings, startup refresh, job retention sweep) continue running silently.
3. **Lightweight & Battery-Friendly:** Unlike Electron (which bundles a dedicated ~150 MB Chromium engine + separate GPU/renderer processes), Tauri uses the OS's already-installed **WebView2** (Windows) or **WKWebView** (macOS).
4. **Offline-First & Private:** Resumes, cover letters, applications, API keys, and job notes live inside the user's own OS AppData folder (`%APPDATA%\Dossier` on Windows, `~/Library/Application Support/Dossier` on macOS).

### Easier for Maintainers (Especially Non-Rust Teams)
1. **95% TypeScript/React, 5% Rust:** All UI, Server Actions, Prisma queries, AI integrations, Gmail sync, and PDF templates stay untouched in `src/`. The Rust layer in `src-tauri/` is a small, heavily commented lifecycle supervisor (~400 lines across 5 files) that rarely needs changes.
2. **Single Codebase for Web + Desktop:** Docker/self-hosted web deployment (`DOSSIER_DESKTOP` unset) remains 100% intact. Desktop mode is purely additive, toggled via `DOSSIER_DESKTOP=1`.
3. **Zero Schema Drift:** Because Dossier uses PostgreSQL-specific SQL (`citext`, `SELECT ... FOR UPDATE`, `pg_advisory_xact_lock`, and 35 existing Prisma migrations), Tauri embeds real PostgreSQL locally rather than maintaining a fragile SQLite fork.
4. **Automated Cross-Platform Releases:** GitHub Actions builds signed Windows `.exe`/`.msi` and macOS `.dmg` installers automatically whenever a git tag `v*` is pushed.

---

## 3. Specification Index

Read the specification in order from architectural overview to concrete module design and decision rationale:

1. **[01-HLD.md — High-Level Design](./01-HLD.md)**
   - System context, process topology, OS storage layout, PDF pipeline, OAuth loopback architecture, background scheduler lifecycle, security trust boundaries, resource budgets, and release distribution pipeline.
2. **[02-LLD.md — Low-Level Design](./02-LLD.md)**
   - Exact repository file structure, boot & shutdown state machines, `/api/health` readiness protocol, `DOSSIER_DESKTOP` bootstrap & launch-token cookie handshake, embedded PostgreSQL lifecycle & migration execution, Playwright system-browser fallback algorithm, Tauri v2 Rust module contracts, capabilities/ACL schema, sidecar packaging layout, and GitHub Actions CI/CD workflow.
3. **[03-ADRs.md — Architecture Decision Records](./03-ADRs.md)**
   - Deep engineering rationale, alternatives evaluated, codebase evidence, trade-offs, and revisit triggers for every major decision:
     - **ADR-001:** Tauri v2 vs. Electron vs. PWA vs. Full Native Rewrite
     - **ADR-002:** Next.js Standalone Sidecar vs. Rewriting Backend in Rust/Zig
     - **ADR-003:** Embedded PostgreSQL vs. SQLite vs. PGlite vs. Hosted Neon
     - **ADR-004:** System Edge/Chrome via Playwright CDP vs. Bundled Chromium vs. Typst/WeasyPrint
     - **ADR-005:** Loopback Security & One-Time Launch Token Auto-Session (`DOSSIER_DESKTOP=1`)
     - **ADR-006:** System Tray Daemon & Background Cron Lifecycle
     - **ADR-007:** OAuth & Multi-User Public Distribution (Google & GitHub Loopback, BYO Client, Future IMAP)
     - **ADR-008:** Build, Distribution, Code Signing & AGPL-3.0 Compliance
     - **ADR-009:** Integration Sync Resilience (Gmail Quota/Pacing & Hourly Polling, Multi-Account GitHub Attribution, Chrome Profile Auto-Sync) & Windows Runtime Hardening
     - **ADR-010:** Non-Destructive UI Decluttering & Direct In-App Cold Email Sender for X Hiring Leads
     - **ADR-011:** Default-All Gmail Sync with Self-Healing Backfill & Direct Base Resume PDF Import
     - **ADR-012:** Unified Sync Date/Range Selection & Categorized, Filterable Inbox UX
     - **ADR-013:** In-App Encrypted Monid API Key Storage (Replacing Env-Only Setup)
     - **ADR-014:** Graceful Partial-Channel Monid Quotes & Profile/Resume Skill Keyword Fallback
     - **ADR-015:** Align Monid X Search (`anyapi /twitter.search`) to Cursorless `lynx` Single-Page Contract
     - **ADR-016:** Almanac Rebrand, Repository Redirects & Zero-Migration Storage Compatibility
     - **ADR-017:** ScrapeCreators X Search Migration, Universal 24-Hour Job Filtering & Compressed `View details` Dropdown Cards
     - **ADR-018:** Sunlit Meadow Wallpaper & Multi-Tier Frosted Glass UI with Print/Accessibility Isolation
     - **ADR-019:** Native In-App Auto-Updater, Authenticated Loopback Control Bridge & Safe Pre-Install Teardown

---

## 4. Non-Goals (Out of Scope for v1)

- **Cloud Sync / Multi-Device Real-Time Sync:** v1 is local-first. Users can already export/import full encrypted JSON backups or point `config.json` to an external PostgreSQL URL (e.g., Neon) if they want cross-device sync.
- **Mobile Apps (iOS / Android):** Tauri v2 supports mobile targets, but Dossier's Next.js Node.js sidecar + embedded PostgreSQL targets desktop operating systems only.
- **Rewriting Next.js Server Actions in Rust:** Deliberately avoided to preserve development velocity and single-codebase maintainability (see [ADR-002](./03-ADRs.md#adr-002-nextjs-standalone-sidecar-vs-rewriting-backend-in-rustzig)).

---

## 5. Glossary

| Term | Definition |
| --- | --- |
| **Sidecar** | A standalone child binary/process bundled inside the desktop app and spawned/terminated by Tauri (here: portable Node.js executing `.next/standalone/server.js`). |
| **WebView2 / WKWebView** | OS-provided native browser rendering engines (Chromium-based Edge WebView2 on Windows, WebKit WKWebView on macOS) used by Tauri instead of bundling a separate browser. |
| **Loopback Interface** | `127.0.0.1` — network interface reachable *only* from the local computer, never from Wi-Fi/LAN/Internet. |
| **Launch Token** | A cryptographically random, single-use 256-bit nonce generated by Tauri per boot and exchanged at `/api/desktop/session` for an HttpOnly encrypted `dossier_session` cookie. |
| **Embedded PostgreSQL** | Official PostgreSQL binaries managed directly by Tauri (`postgresql_embedded`) using a private local data directory and ephemeral loopback port — zero Docker or global system Postgres required. |
| **CDP** | Chrome DevTools Protocol — the wire protocol Playwright uses to drive headless Microsoft Edge or Google Chrome to print `/print/*` pages to pixel-accurate PDFs. |
