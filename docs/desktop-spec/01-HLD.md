# 01 — High-Level Design (HLD): Dossier Desktop (Option C)

> **Audience:** Architects, maintainers, contributors, and security reviewers.
> **Scope:** System context, runtime topology, data persistence, PDF rendering, external OAuth/AI flows, security boundaries, and distribution architecture.

---

## 1. System Context Diagram

Dossier Desktop runs as a **self-contained local application** on the user's machine. All personal data (profile, resumes, cover letters, applications, job postings, encrypted API/OAuth tokens) remains strictly on local disk. Outbound network calls happen *only* when the user configures an external service (AI provider, Gmail/Calendar, GitHub, or job boards).

```mermaid
flowchart LR
    User["User (Keyboard / Mouse / OS Tray)"]

    subgraph Machine["User's Desktop Machine (Windows / macOS / Linux)"]
        subgraph TauriApp["Dossier Desktop App (Tauri v2 Native Binary)"]
            WebView["OS WebView\n(WebView2 / WKWebView)"]
            Supervisor["Rust Lifecycle Supervisor\n(Tray, Single-Instance, Boot, Shutdown)"]
        end

        subgraph Sidecar["Managed Local Runtime (127.0.0.1 only)"]
            NextJS["Next.js 16 Standalone Server\n(Node.js 24 Runtime + 6 Cron Schedulers)"]
            PG["Embedded PostgreSQL 16\n(127.0.0.1:ephemeral_port)"]
        end

        Browser["System Browser\n(Edge / Chrome — Headless CDP for PDF\n& Interactive Tab for Google/GitHub OAuth)"]
        Disk[("OS AppData Directory\npgdata/, backups/, desktop-secret, config.json")]
    end

    subgraph External["Optional External Services (HTTPS Outbound Only)"]
        AI["AI Providers\n(OpenAI / Anthropic / Mistral / Local Ollama)"]
        Google["Google APIs\n(Gmail & Calendar OAuth)"]
        GitHub["GitHub APIs\n(Work Summaries & Releases)"]
        Jobs["Job Sources\n(JSearch / Adzuna / Arbeitsagentur / Monid)"]
    end

    User <--> WebView
    User <--> Supervisor
    Supervisor -->|"Spawns, monitors, stops"| PG
    Supervisor -->|"Spawns, healthchecks, stops"| NextJS
    Supervisor -->|"Opens external URLs"| Browser
    WebView <-->|"HTTP (127.0.0.1:port)\nHttpOnly JWE Session Cookie"| NextJS
    NextJS <-->|"TCP (127.0.0.1:pg_port)\n@prisma/adapter-pg"| PG
    NextJS -->|"On-demand PDF print\n(Signed Print Token)"| Browser
    PG <--> Disk
    NextJS <--> Disk
    NextJS -.->|"HTTPS (only when configured)"| AI
    NextJS -.->|"HTTPS (only when connected)"| Google
    NextJS -.->|"HTTPS (only when connected)"| GitHub
    NextJS -.->|"HTTPS (only when enabled)"| Jobs
```

---

## 2. Runtime Process Topology

Unlike a monolithic desktop app where UI crashes bring down the database or background jobs, Option C isolates responsibilities across **three clean OS processes** (plus a short-lived fourth process only while exporting a PDF):

| Process | Binary / Runtime | Lifetime | Network Binding | Responsibility |
| --- | --- | --- | --- | --- |
| **1. Tauri Shell** | `dossier.exe` / `Dossier.app` (Rust + OS WebView) | App lifetime (hides to tray on window close) | None (client only) | Single-instance lock, OS window & tray icon, splash screen, external link routing, process supervision, clean shutdown. |
| **2. Embedded PostgreSQL** | Official `postgres` binary via `postgresql_embedded` | Started first on boot; stopped last on Quit (`pg_ctl stop -m fast`) | `127.0.0.1:<pg_port>` (ephemeral) | Relational storage, `citext`, `FOR UPDATE` row locks, `pg_advisory_xact_lock`, ACID persistence. |
| **3. Next.js Sidecar** | Bundled portable `node` running `.next/standalone/server.js` | Started after DB migrations; stopped before DB on Quit | `127.0.0.1:<app_port>` (ephemeral or preferred) | React SSR, Server Actions, API routes, Prisma ORM, encrypted secret management, 6 background schedulers. |
| **4. Headless PDF Browser** | User's pre-installed Edge/Chrome via `playwright-core` CDP | **On-demand only**; auto-closed after 5 minutes idle (`IDLE_MS`) | Connects only to `http://127.0.0.1:<app_port>/print/*` | Pixel-accurate resume & cover-letter PDF generation matching live preview CSS. |

### Why Separate Processes Instead of Merging Everything?
- **Crash containment:** If the WebView reloads or closes to the tray, Node.js crons and PostgreSQL keep running uninterrupted. If headless Chrome crashes during a PDF render, `src/lib/pdf/render.ts` automatically clears the pool and relaunches on the next render without impacting the UI or database.
- **Zero memory bloat while idle:** Headless Chromium/Edge is only in memory during PDF export and exits automatically 5 minutes later. Closing the main window to the system tray lets the OS page out WebView renderer memory while keeping Node.js (~90 MB) and Postgres (~35 MB) ready for background sync.

---

## 3. Data & Storage Architecture

All persistent user data lives outside the application installation directory so **app updates and uninstalls never erase user data**, and standard OS backup tools (Time Machine, OneDrive/Windows Backup) can back it up seamlessly.

### OS AppData Paths

| OS | Root Data Directory (`DOSSIER_DATA_DIR`) |
| --- | --- |
| **Windows** | `%APPDATA%\me.aien.dossier\` (e.g., `C:\Users\<user>\AppData\Roaming\me.aien.dossier\`) |
| **macOS** | `~/Library/Application Support/me.aien.dossier/` |
| **Linux** | `$XDG_DATA_HOME/me.aien.dossier/` or `~/.local/share/me.aien.dossier/` |

### Directory Layout

```text
<AppData>/me.aien.dossier/
├── config.json          # Optional user overrides (external DATABASE_URL, fixed port, auto-start)
├── desktop-secret       # Auto-generated 48-byte base64url master secret (chmod 0600 on Unix)
├── pgdata/              # Embedded PostgreSQL 16 data cluster (WAL, tables, indexes)
├── pg-bin/              # Cached PostgreSQL binaries (downloaded once if not bundled)
├── backups/             # Automated nightly 03:00 JSON exports & pre-import snapshots
└── logs/
    ├── tauri.log        # Rust supervisor lifecycle logs (rotated)
    ├── server.log       # Next.js stdout/stderr
    └── postgres.log     # PostgreSQL daemon logs
```

### Secret & Encryption Lifecycle
Dossier encrypts sensitive fields stored in PostgreSQL (AI provider API keys, Google/GitHub OAuth client secrets & refresh tokens, job source API keys) using **HKDF-SHA256 derived keys** (`src/lib/keys.ts`) seeded from `DOSSIER_SECRET`.
- On **first desktop launch**, if `desktop-secret` does not exist, `desktop-bootstrap` generates 48 cryptographically random bytes (`crypto.randomBytes(48).toString("base64url")`) and writes it atomically with owner-only permissions (`0600`).
- On **subsequent launches**, the same secret is loaded so every encrypted credential in `pgdata/` decrypts cleanly.
- Power users who migrate a backup from Docker to Desktop (or vice versa) can keep using Dossier's built-in JSON export/import (`src/lib/backups.ts`), which is secret-independent.

---

## 4. End-to-End Boot & Shutdown Flow

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant Tauri as Tauri v2 Shell (Rust)
    participant PG as Embedded PostgreSQL
    participant Migrator as Prisma Migrate + Seed
    participant Next as Next.js Sidecar (Node)
    participant WebView as OS WebView

    User->>Tauri: Launches Dossier
    Tauri->>Tauri: Acquire Single-Instance Lock\n(if already running, focus existing window & exit)
    Tauri->>WebView: Show Splash Screen ("Starting Dossier...")
    Tauri->>Tauri: Load/Create AppData dir, config.json, launch_token

    alt No external DATABASE_URL in config.json
        Tauri->>PG: Start Embedded PostgreSQL on 127.0.0.1:<pg_port>
        PG-->>Tauri: Ready (pg_isready OK)
        Tauri->>PG: Ensure database "dossier" exists
    end

    Tauri->>Migrator: Run `prisma migrate deploy` + `seed.mjs`
    Migrator-->>Tauri: Migrations & built-in themes applied (exit 0)

    Tauri->>Next: Spawn Node sidecar on 127.0.0.1:<app_port>\n(DOSSIER_DESKTOP=1, DOSSIER_DESKTOP_LAUNCH_TOKEN, DATABASE_URL)
    loop Every 200ms (max 30s)
        Tauri->>Next: GET http://127.0.0.1:<app_port>/api/health
        Next-->>Tauri: 200 { status: "ok", db: "ok" }
    end

    Tauri->>WebView: Navigate to /api/desktop/session?token=<launch_token>
    Next->>Next: Verify & consume one-time launch_token\nMint HttpOnly JWE `dossier_session` cookie
    Next-->>WebView: 302 Redirect -> /
    WebView-->>User: Dossier Dashboard Ready

    Note over User,Next: User closes window [X] -> Window hides to System Tray (services keep running)

    User->>Tauri: Tray Menu -> "Quit Dossier"
    Tauri->>Next: Graceful terminate (SIGTERM / job object kill)
    Next-->>Tauri: Exited
    Tauri->>PG: pg_ctl stop -m fast (flush WAL cleanly)
    PG-->>Tauri: Exited
    Tauri-->>User: Process exits cleanly (0)
```

---

## 5. PDF Rendering Pipeline (Zero-Bloat Strategy)

Dossier's resume & cover-letter exports depend on Chromium's CSS Paged Media engine (`@page`, web fonts, exact line breaks) so the downloaded PDF matches the live preview pixel-for-pixel.

In Docker, Dossier ships Playwright's ~150 MB Chromium binary. On desktop, **nearly 100% of Windows machines already have Microsoft Edge (Chromium)** and most macOS machines have Chrome/Edge/Brave installed.

Option C keeps `playwright-core` (tiny ~1.5 MB JS library) and resolves the browser in strict priority order:
1. `DOSSIER_CHROME_EXECUTABLE` (explicit user/admin override)
2. `DOSSIER_PDF_CHANNEL` (explicit channel override: `msedge` | `chrome` | `chromium`)
3. **Desktop Auto-Detection (`DOSSIER_DESKTOP=1`):**
   - Windows: try system `msedge` → system `chrome` → bundled Playwright Chromium
   - macOS/Linux: try system `chrome` → system `msedge` → bundled Playwright Chromium
4. **Server/Docker Default (`DOSSIER_DESKTOP` unset):**
   - Try bundled Playwright Chromium first (100% backward compatible with Docker & existing tests) → fallback to system `msedge` / `chrome`.

Every PDF render still uses Dossier's signed one-time `PRINT_TOKEN_HEADER` and `context.route("**/*")` egress block so headless Edge/Chrome can **only** talk to `http://127.0.0.1:<app_port>` and never leaks resume data over the network.

---

## 6. OAuth Loopback & External Browser Architecture

Google explicitly blocks OAuth 2.0 sign-in inside embedded WebViews (`Error 403: disallowed_useragent`, RFC 8252). Option C handles this natively:

```mermaid
sequenceDiagram
    participant WV as Tauri WebView
    participant Next as Next.js Sidecar (127.0.0.1:port)
    participant Sys as System Browser (Edge/Chrome/Safari)
    participant Google as Google OAuth

    WV->>Next: Click "Connect Google" (GET /api/google/start)
    Next->>Next: Sign 10-min OAuth state JWT (DOSSIER_SECRET)
    Next-->>WV: Redirect URL -> accounts.google.com/...
    WV->>Sys: Tauri intercepts external host -> opens System Browser
    Sys->>Google: User signs in & approves scopes
    Google-->>Sys: 302 -> http://127.0.0.1:<port>/api/google/callback?code=...&state=...
    Sys->>Next: GET /api/google/callback
    Next->>Next: Verify signed state JWT (proves this Dossier instance started flow)\nExchange code for refresh_token -> encrypt & save in PostgreSQL
    Next-->>Sys: Show "Connected to Dossier — you may close this tab" (or redirect)
    WV->>WV: Settings page detects connected account on window focus
```

> **Port Stability Note:** Google OAuth for "Desktop app" clients allows **any loopback port** on `http://127.0.0.1:<port>/...` per RFC 8252 §7.3, whereas "Web application" clients require a fixed redirect URI. Therefore, Option C prefers a **deterministic default port (`34821`)** first and only falls back to an OS ephemeral port if `34821` is already occupied — so both Web and Desktop OAuth clients work reliably out of the box.

---

## 7. Security Model & Trust Boundaries

| Threat Vector | Mitigation in Option C |
| --- | --- |
| **LAN / Wi-Fi network exposure** | Both Embedded PostgreSQL and Next.js bind strictly to `127.0.0.1` (`HOSTNAME=127.0.0.1`), never `0.0.0.0`. Firewall cannot expose Dossier to the network. |
| **Malicious website hitting `localhost` (CSRF / DNS rebinding)** | Next.js **never** disables authentication on `127.0.0.1`. All pages, Server Actions, and API routes still require a valid `HttpOnly; SameSite=Lax` encrypted JWE `dossier_session` cookie. The `/api/desktop/session` bootstrap endpoint requires a 256-bit single-use launch token known only to Tauri and invalidates it immediately on first use. |
| **Untrusted WebView IPC escalation** | Tauri v2's default-deny capability system (`capabilities/default.json`) grants the WebView minimal permissions (window focus + opening `https://` links in the system browser). The WebView has **zero** arbitrary filesystem or shell-exec IPC commands; all privileged work happens inside validated Next.js APIs/Server Actions or the Rust supervisor. |
| **Plaintext secrets on disk** | `desktop-secret` is stored with owner-only `0600` permissions; all API keys and OAuth tokens in PostgreSQL are encrypted with HKDF-derived AES-GCM keys (`src/lib/secrets.ts`). |
| **Orphaned background processes** | On Windows, Tauri assigns child processes to a Job Object / kills on graceful exit; on macOS/Linux, Tauri explicitly sends `SIGTERM` to Node and runs `pg_ctl stop -m fast` before exiting. |

---

## 8. Resource & Size Budget

| Metric | Docker + Browser | Electron + Bundled Chromium | **Option C: Tauri v2** |
| --- | --- | --- | --- |
| **Installer Download Size** | ~1.2 GB (image layers) | ~320–400 MB | **~50–70 MB** (or ~28 MB if PG downloads on first run) |
| **Idle RAM (Window Open)** | ~1,800–4,000 MB | ~450–650 MB | **~180–260 MB** (WebView2 ~70 MB + Node ~90 MB + PG ~35 MB) |
| **Idle RAM (Minimized to Tray)** | ~1,800–4,000 MB | ~300–450 MB | **~125–150 MB** (Node + PG only) |
| **Peak RAM (Printing PDF)** | ~2,300 MB | ~750 MB | **~380–480 MB** (drops back after 5 min idle) |
| **Cold Start Time (2nd Launch)** | 15–45 s (Docker boot) | 4–6 s | **~2–4 s** |

---

## 9. Distribution & Release Pipeline

```mermaid
flowchart LR
    Tag["Git Tag Push\n(e.g. v1.10.0)"] --> GHA["GitHub Actions Matrix"]
    GHA --> Win["windows-latest\nnext build -> prepare-desktop-sidecar -> tauri build\nOutputs: .msi + NSIS .exe"]
    GHA --> MacA["macos-latest (arm64)\nOutputs: Apple Silicon .dmg"]
    GHA --> MacI["macos-13 (x64)\nOutputs: Intel .dmg"]
    Win --> Release["GitHub Releases\n(Free CDN Hosting — $0/mo)"]
    MacA --> Release
    MacI --> Release
    Release --> Users["End Users\nDownload & Double-Click"]
```
