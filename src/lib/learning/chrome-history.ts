import "server-only";

import { copyFile, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type ChromeVisit = {
  kind: "youtube" | "vault" | "web";
  url: string;
  title: string;
  domain: string;
  visitedAt: string;
  topic?: string;
};

const GENERAL_NOISE_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "google.com",
  "mail.google.com",
  "calendar.google.com",
  "accounts.google.com",
  "drive.google.com",
  "docs.google.com",
  "meet.google.com",
  "x.com",
  "twitter.com",
  "instagram.com",
  "facebook.com",
  "reddit.com",
  "whatsapp.com",
  "web.whatsapp.com",
  "discord.com",
  "slack.com",
  "linkedin.com",
  "netflix.com",
  "spotify.com",
  "primevideo.com",
  "hotstar.com",
  "amazon.com",
  "amazon.in",
  "flipkart.com",
  "swiggy.com",
  "zomato.com",
  "chatgpt.com",
  "claude.ai",
]);

function isNoiseGeneralHost(host: string): boolean {
  if (!host || host === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return true;
  for (const noise of GENERAL_NOISE_HOSTS) {
    if (host === noise || host.endsWith(`.${noise}`)) return true;
  }
  return false;
}

export type ChromeProfileInfo = {
  dir: string;
  name: string;
  email: string;
  label: string;
  historyPath: string;
};

/** Normalizes any URL or host into a clean lowercase domain without leading www. */
export function normalizeDomain(input: string): string {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return "";
  try {
    const url = /^https?:\/\//i.test(trimmed) ? new URL(trimmed) : new URL(`https://${trimmed}`);
    return url.hostname.replace(/^www\./, "");
  } catch {
    return trimmed.replace(/^www\./, "").split("/")[0] ?? "";
  }
}

/** OS-specific Chrome User Data directory. */
export function defaultChromeUserDataDir(): string {
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
    return path.join(localAppData, "Google", "Chrome", "User Data");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "Google", "Chrome");
  }
  return path.join(os.homedir(), ".config", "google-chrome");
}

/** Default Chrome History SQLite path for the current OS (Windows, macOS, Linux). */
export function defaultChromeHistoryPath(): string {
  return path.join(defaultChromeUserDataDir(), "Default", "History");
}

/**
 * Discovers installed Chrome profiles from Chrome's `Local State` file
 * so the user can choose a single profile (e.g. Personal vs Work) to sync.
 */
export async function listChromeProfiles(): Promise<ChromeProfileInfo[]> {
  const userDataDir = defaultChromeUserDataDir();
  const localStatePath = path.join(userDataDir, "Local State");
  try {
    const raw = await readFile(/*turbopackIgnore: true*/ localStatePath, "utf8");
    const parsed = JSON.parse(raw) as {
      profile?: {
        info_cache?: Record<string, { name?: string; user_name?: string; shortcut_name?: string }>;
      };
    };
    const cache = parsed.profile?.info_cache ?? {};
    const entries = Object.entries(cache).sort(([a], [b]) => {
      if (a === "Default") return -1;
      if (b === "Default") return 1;
      return a.localeCompare(b, undefined, { numeric: true });
    });

    const profiles: ChromeProfileInfo[] = [];
    for (const [dir, meta] of entries) {
      const historyPath = path.join(userDataDir, dir, "History");
      try {
        await stat(/*turbopackIgnore: true*/ historyPath);
      } catch {
        continue;
      }
      const name = (meta.name || meta.shortcut_name || dir).trim();
      const email = (meta.user_name || "").trim();
      const label = email && email.toLowerCase() !== name.toLowerCase() ? `${name} (${email}) — ${dir}` : `${name} — ${dir}`;
      profiles.push({ dir, name, email, label, historyPath });
    }
    return profiles;
  } catch {
    const fallback = defaultChromeHistoryPath();
    try {
      await stat(/*turbopackIgnore: true*/ fallback);
      return [{ dir: "Default", name: "Default", email: "", label: "Default", historyPath: fallback }];
    } catch {
      return [];
    }
  }
}

// Chrome stores timestamps as microseconds since 1601-01-01T00:00:00Z (~1.34e16),
// which exceeds JS Number.MAX_SAFE_INTEGER (9.007e15). Use BigInt for the SQLite
// bound parameter and convert to Unix milliseconds inside SQLite so returned values
// are always safe JavaScript numbers.
const CHROME_EPOCH_OFFSET_MS = 11_644_473_600_000;
const CHROME_EPOCH_OFFSET_MS_BIGINT = BigInt(CHROME_EPOCH_OFFSET_MS);
const msToChromeMicrosBigInt = (ms: number) => (BigInt(Math.floor(ms)) + CHROME_EPOCH_OFFSET_MS_BIGINT) * BigInt(1000);

/**
 * Safely reads Chrome's local History SQLite database by copying it to a temp folder first
 * (so Chrome never gets locked), returning:
 * 1) YouTube watch pages (`youtube.com/watch?v=...`)
 * 2) Pages whose domain matches the user's Learning Vault whitelist
 * 3) Optionally (when Jev System 1 classifier is active), recent non-noise web pages for auto-discovery.
 */
export async function readChromeLearningHistory({
  historyPath,
  vaultDomains,
  sinceHours = 168,
  sinceMs,
  untilMs,
  includeGeneralCandidates = false,
}: {
  historyPath?: string | null;
  vaultDomains: { domain: string; topic: string }[];
  sinceHours?: number;
  sinceMs?: number;
  untilMs?: number;
  includeGeneralCandidates?: boolean;
}): Promise<{ visits: ChromeVisit[]; pathUsed: string; available: boolean; scannedCount: number; error?: string }> {
  const source = historyPath?.trim() || defaultChromeHistoryPath();
  try {
    await stat(/*turbopackIgnore: true*/ source);
  } catch {
    return { visits: [], pathUsed: source, available: false, scannedCount: 0, error: `Chrome History not found at ${source}` };
  }

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "dossier-chrome-"));
  const copyPath = path.join(tmpDir, "History");
  try {
    await copyFile(/*turbopackIgnore: true*/ source, copyPath);
    // Copy WAL/SHM if present so very recent visits are visible.
    await copyFile(/*turbopackIgnore: true*/ `${source}-wal`, `${copyPath}-wal`).catch(() => {});
    await copyFile(/*turbopackIgnore: true*/ `${source}-shm`, `${copyPath}-shm`).catch(() => {});

    // Node 24 built-in SQLite (zero native compilation required).
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(copyPath, { open: true, readOnly: true });
    try {
      const cutoff = msToChromeMicrosBigInt(sinceMs ?? Date.now() - sinceHours * 60 * 60 * 1000);
      const rows = (
        untilMs !== undefined
          ? db
              .prepare(
                `SELECT url, title, ((last_visit_time / 1000) - ${CHROME_EPOCH_OFFSET_MS}) AS last_visit_ms
                 FROM urls
                 WHERE last_visit_time >= ? AND last_visit_time <= ?
                 ORDER BY last_visit_time DESC
                 LIMIT 5000`,
              )
              .all(cutoff, msToChromeMicrosBigInt(untilMs))
          : db
              .prepare(
                `SELECT url, title, ((last_visit_time / 1000) - ${CHROME_EPOCH_OFFSET_MS}) AS last_visit_ms
                 FROM urls
                 WHERE last_visit_time >= ?
                 ORDER BY last_visit_time DESC
                 LIMIT 5000`,
              )
              .all(cutoff)
      ) as { url: string; title: string; last_visit_ms: number }[];

      const vaultMap = new Map<string, string>();
      for (const entry of vaultDomains) {
        const d = normalizeDomain(entry.domain);
        if (d) vaultMap.set(d, entry.topic);
      }

      const visits: ChromeVisit[] = [];
      const generalCandidates: ChromeVisit[] = [];
      const seen = new Set<string>();

      for (const row of rows) {
        if (!row.url || !row.title?.trim()) continue;
        let parsed: URL;
        try {
          parsed = new URL(row.url);
        } catch {
          continue;
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
        const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
        const visitedAt = new Date(Number(row.last_visit_ms)).toISOString();

        // 1. YouTube videos, livestreams, and playlists (skip homepage/feed/search/redirect noise)
        const isYtHost = host === "youtube.com" || host === "m.youtube.com" || host === "youtu.be";
        if (isYtHost) {
          let canonicalYtUrl: string | null = null;
          let key: string | null = null;
          if (host === "youtu.be" && parsed.pathname.length > 1) {
            const id = parsed.pathname.slice(1).split("/")[0];
            if (id) {
              key = `yt:${id}`;
              canonicalYtUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
            }
          } else if (parsed.pathname === "/watch" && parsed.searchParams.has("v")) {
            const id = parsed.searchParams.get("v")!;
            key = `yt:${id}`;
            canonicalYtUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
          } else if (parsed.pathname.startsWith("/live/")) {
            const id = parsed.pathname.slice(6).split("/")[0];
            if (id) {
              key = `yt:${id}`;
              canonicalYtUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
            }
          } else if (parsed.pathname === "/playlist" && parsed.searchParams.has("list")) {
            const list = parsed.searchParams.get("list")!;
            key = `ytlist:${list}`;
            canonicalYtUrl = `https://www.youtube.com/playlist?list=${encodeURIComponent(list)}`;
          }

          if (key && canonicalYtUrl) {
            if (seen.has(key)) continue;
            seen.add(key);
            const cleanTitle = row.title.replace(/\s*-\s*YouTube$/i, "").replace(/^\(\d+\)\s*/, "").trim();
            if (!cleanTitle || cleanTitle.toLowerCase() === "youtube") continue;
            visits.push({
              kind: "youtube",
              url: canonicalYtUrl,
              title: cleanTitle,
              domain: "youtube.com",
              visitedAt,
            });
          }
          continue;
        }

        // 2. Website Vault whitelist match (exact domain or subdomain)
        let matchedTopic: string | undefined;
        let matchedDomain: string | undefined;
        for (const [vaultDomain, topic] of vaultMap) {
          if (host === vaultDomain || host.endsWith(`.${vaultDomain}`)) {
            matchedDomain = vaultDomain;
            matchedTopic = topic;
            break;
          }
        }
        if (matchedDomain) {
          const canonical = `${parsed.origin}${parsed.pathname}`;
          if (seen.has(canonical)) continue;
          seen.add(canonical);
          visits.push({
            kind: "vault",
            url: row.url,
            title: row.title.trim().slice(0, 180),
            domain: matchedDomain,
            visitedAt,
            topic: matchedTopic,
          });
          continue;
        }

        // 3. Optional general web reading candidates (only when Jev System 1 classifier is active)
        if (includeGeneralCandidates && generalCandidates.length < 35 && !isNoiseGeneralHost(host)) {
          const canonical = `${parsed.origin}${parsed.pathname}`;
          if (seen.has(canonical)) continue;
          const cleanTitle = row.title.trim().slice(0, 180);
          if (cleanTitle.length < 8 || /^(sign in|log in|login|auth|redirect|loading)/i.test(cleanTitle)) continue;
          seen.add(canonical);
          generalCandidates.push({
            kind: "web",
            url: row.url,
            title: cleanTitle,
            domain: host,
            visitedAt,
          });
        }
      }

      return {
        visits: [...visits.slice(0, 60), ...generalCandidates],
        pathUsed: source,
        available: true,
        scannedCount: rows.length,
      };
    } finally {
      db.close();
    }
  } catch (error) {
    return {
      visits: [],
      pathUsed: source,
      available: false,
      scannedCount: 0,
      error: error instanceof Error ? error.message : "Could not read Chrome History SQLite file.",
    };
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
