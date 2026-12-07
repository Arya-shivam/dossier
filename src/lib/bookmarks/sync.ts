import "server-only";

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { z } from "zod";

import { BookmarkStatus, DigestKind } from "@/generated/prisma/enums";
import { getAiProvider } from "@/lib/ai";
import { isAiConfigured } from "@/lib/ai/config";
import { jevClassifyBookmark, loadJevConfig, mapConcurrent } from "@/lib/ai/jev";
import { dayOf } from "@/lib/calendar-view";
import { tryReadDesktopXCookies } from "@/lib/desktop-x-auth";
import { env } from "@/lib/env";
import { logServerError } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import { decryptSecret, X_COOKIE_AUTH_TOKEN, X_COOKIE_CT0 } from "@/lib/secrets";
import { loadSettings } from "@/lib/settings-data";
import { resolveSyncWindow, type SyncRangeInput } from "@/lib/sync-range";
import { lastKnownTimeZone } from "@/lib/time-zone";

const execFileAsync = promisify(execFile);

export const BOOKMARK_CATEGORIES = ["job", "repo", "article", "tutorial", "tool", "idea", "other"] as const;

export function defaultFieldTheoryPath(): string {
  return path.join(os.homedir(), ".fieldtheory", "bookmarks", "bookmarks.jsonl");
}

export type ParsedBookmark = {
  tweetId: string;
  authorHandle: string;
  authorName: string;
  url: string;
  text: string;
  bookmarkedAt: Date | null;
};

/** Tolerantly parses one Field Theory JSONL line into a normalized XBookmark record. */
export function parseFieldTheoryLine(line: string): ParsedBookmark | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }

  const tweetId = String(raw.tweet_id ?? raw.id ?? raw.rest_id ?? raw.tweetId ?? "").trim();
  if (!tweetId) return null;

  const authorObj = (typeof raw.author === "object" && raw.author !== null ? raw.author : typeof raw.user === "object" && raw.user !== null ? raw.user : null) as Record<string, unknown> | null;
  const rawHandle = String(
    raw.author_handle ??
      raw.authorHandle ??
      raw.screen_name ??
      raw.username ??
      raw.handle ??
      authorObj?.screen_name ??
      authorObj?.username ??
      authorObj?.handle ??
      (typeof raw.author === "string" ? raw.author : "") ??
      "",
  )
    .trim()
    .replace(/^@/, "");
  const authorName = String(raw.author_name ?? raw.authorName ?? authorObj?.name ?? rawHandle ?? "").trim();
  const text = String(raw.full_text ?? raw.text ?? raw.content ?? raw.note_tweet_text ?? "").trim();
  if (!text) return null;

  const urlRaw = String(raw.url ?? raw.tweet_url ?? raw.permalink ?? "").trim();
  const url = /^https?:\/\//i.test(urlRaw)
    ? urlRaw
    : rawHandle
      ? `https://x.com/${rawHandle}/status/${tweetId}`
      : `https://x.com/i/web/status/${tweetId}`;

  // Field Theory GraphQL sync intentionally stores `bookmarkedAt: null` and keeps real timestamps in `postedAt` / `syncedAt`.
  const dateRaw =
    raw.bookmarked_at ??
    raw.bookmarkedAt ??
    raw.postedAt ??
    raw.posted_at ??
    raw.created_at ??
    raw.createdAt ??
    raw.syncedAt ??
    raw.synced_at ??
    raw.timestamp;
  let bookmarkedAt: Date | null = null;
  if (typeof dateRaw === "number") {
    bookmarkedAt = new Date(dateRaw > 1e12 ? dateRaw : dateRaw * 1000);
  } else if (typeof dateRaw === "string" && dateRaw.trim()) {
    const parsed = new Date(dateRaw);
    if (!Number.isNaN(parsed.getTime())) bookmarkedAt = parsed;
  }

  return {
    tweetId,
    authorHandle: rawHandle ? `@${rawHandle}` : "",
    authorName,
    url,
    text: text.slice(0, 10_000),
    bookmarkedAt,
  };
}

function parseTweetSnowflake(tweetId: string): bigint | null {
  if (!/^\d+$/.test(tweetId)) return null;
  try {
    return BigInt(tweetId);
  } catch {
    return null;
  }
}

/**
 * Selects the newest bookmarks to consider for sync regardless of whether
 * `bookmarks.jsonl` is ordered newest-first (Field Theory GraphQL) or oldest-first.
 */
export function selectBookmarksForSync(
  allParsed: readonly ParsedBookmark[],
  window: { isExplicit: boolean; hasUpperBound: boolean; since: Date; until: Date },
): ParsedBookmark[] {
  const sortedNewestFirst = [...allParsed].sort((a, b) => {
    const aMs = a.bookmarkedAt?.getTime() ?? 0;
    const bMs = b.bookmarkedAt?.getTime() ?? 0;
    if (aMs !== bMs) return bMs - aMs;
    const aId = parseTweetSnowflake(a.tweetId);
    const bId = parseTweetSnowflake(b.tweetId);
    if (aId !== null && bId !== null && aId !== bId) return bId > aId ? 1 : -1;
    return 0;
  });

  if (window.isExplicit) {
    return sortedNewestFirst
      .filter((item) => {
        if (!item.bookmarkedAt) return !window.hasUpperBound;
        const ts = item.bookmarkedAt.getTime();
        if (ts < window.since.getTime()) return false;
        if (window.hasUpperBound && ts > window.until.getTime()) return false;
        return true;
      })
      .slice(0, 500);
  }

  return sortedNewestFirst.slice(0, 250);
}

/** Extracts the Chrome profile folder name (e.g. "Default", "Profile 1") from a configured Chrome History path. */
export function extractChromeProfileDirectory(historyPath?: string | null): string | null {
  const trimmed = historyPath?.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  if (parts.length < 2) return null;
  const fileName = parts[parts.length - 1] ?? "";
  if (fileName.toLowerCase() !== "history") return null;
  const profileDir = parts[parts.length - 2]?.trim() ?? "";
  return profileDir || null;
}

const FT_SYNC_ARGS = ["sync", "--no-media", "--yes", "--max-minutes", "3"] as const;
const FT_SYNC_TIMEOUT_MS = 180_000;

export type FieldTheoryCookies = {
  ct0: string;
  authToken: string;
};

export type FieldTheoryCliCommand = {
  source: "bundled" | "path";
  command: string;
  args: string[];
};

/**
 * Resolves how to invoke Field Theory CLI (`ft`):
 * 1. Bundled sidecar CLI via `DOSSIER_FIELDTHEORY_CLI` (set by Dossier Desktop's Tauri shell)
 *    executed directly by Dossier's own bundled portable Node (`process.execPath`) — zero shell,
 *    zero global `npm i -g fieldtheory` required.
 * 2. Sibling sidecar tools path (`../tools/node_modules/fieldtheory/bin/ft.mjs`) if running
 *    inside a staged desktop sidecar without the env var set.
 * 3. System PATH fallback (`ft.cmd` / `ft`) for Docker / self-hosted installs.
 */
export function resolveFieldTheoryCliCommand({
  cliEnvPath,
  execPath = process.execPath,
  cwd = process.cwd(),
  platform = process.platform,
  fileExists = existsSync,
  chromeProfileDirectory,
  cookies,
}: {
  cliEnvPath?: string | null;
  execPath?: string;
  cwd?: string;
  platform?: NodeJS.Platform;
  fileExists?: (filePath: string) => boolean;
  chromeProfileDirectory?: string | null;
  cookies?: FieldTheoryCookies | null;
} = {}): FieldTheoryCliCommand {
  const extraArgs: string[] = [];
  if (cookies?.ct0 && cookies?.authToken) {
    extraArgs.push("--cookies", cookies.ct0, cookies.authToken);
  } else if (chromeProfileDirectory && chromeProfileDirectory !== "Default") {
    extraArgs.push("--chrome-profile-directory", chromeProfileDirectory);
  }

  const candidates = [
    cliEnvPath?.trim() || null,
    path.resolve(cwd, "..", "tools", "node_modules", "fieldtheory", "bin", "ft.mjs"),
    path.resolve(cwd, "src-tauri", "resources", "sidecar", "tools", "node_modules", "fieldtheory", "bin", "ft.mjs"),
  ].filter((candidate): candidate is string => Boolean(candidate));

  for (const scriptPath of candidates) {
    if (fileExists(scriptPath)) {
      return {
        source: "bundled",
        command: execPath,
        args: [scriptPath, ...FT_SYNC_ARGS, ...extraArgs],
      };
    }
  }

  return {
    source: "path",
    command: platform === "win32" ? "ft.cmd" : "ft",
    args: [...FT_SYNC_ARGS, ...extraArgs],
  };
}

/** Converts raw Field Theory CLI failures into concise, actionable messages without leaking cookies. */
export function formatFieldTheoryCliError(raw: { stderr?: unknown; stdout?: unknown; message?: unknown }): string {
  const stderr = typeof raw.stderr === "string" ? raw.stderr : "";
  const stdout = typeof raw.stdout === "string" ? raw.stdout : "";
  const rawMessage = typeof raw.message === "string" ? raw.message : "";
  // Prefer stderr/stdout so the Node execFile "Command failed: ... --cookies ..." line is never exposed.
  const combined = `${stderr}\n${stdout}\n${rawMessage.replace(/--cookies\s+\S+(?:\s+\S+)?/g, "--cookies [redacted]")}`.trim();

  if (/EBUSY|resource busy or locked/i.test(combined)) {
    return "Chrome is open and locking its Cookies database — click Connect X to sign in once inside Almanac (works while Chrome stays open).";
  }
  if (/Could not decrypt|empty after decryption|DPAPI|Safe Storage|Keychain|v11|app_bound/i.test(combined)) {
    return "Chrome blocked automatic X cookie decryption — click Connect X to link your X session directly inside Almanac.";
  }
  if (/No ct0 CSRF cookie found|not logged into X/i.test(combined)) {
    return "No X session found — click Connect X to sign into x.com inside Almanac for automatic bookmark sync.";
  }
  if (/\b(401|403)\b|Unauthorized|Could not authenticate|expired|CSRF/i.test(combined)) {
    return "Your X session expired — click Reconnect X to refresh your session.";
  }
  if (/ENOENT|not recognized as an internal or external command|ft CLI not found/i.test(combined)) {
    return "Field Theory CLI could not be found.";
  }

  const firstUsefulLine = (stderr || stdout)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith("Command failed:"));

  if (firstUsefulLine) {
    return firstUsefulLine.replace(/^Error:\s*/i, "").slice(0, 180);
  }
  return "Field Theory CLI sync failed — click Connect X to link your X session inside Almanac.";
}

/** Runs `ft sync --no-media --yes --max-minutes 3` using the bundled desktop CLI first, else PATH. */
async function tryRunFieldTheoryCli(options: {
  chromeProfileDirectory?: string | null;
  cookies?: FieldTheoryCookies | null;
} = {}): Promise<{ ran: boolean; source: "bundled" | "path" | "none"; note?: string }> {
  const resolved = resolveFieldTheoryCliCommand({
    cliEnvPath: env.DOSSIER_FIELDTHEORY_CLI,
    chromeProfileDirectory: options.chromeProfileDirectory,
    cookies: options.cookies,
  });
  try {
    await execFileAsync(resolved.command, resolved.args, {
      timeout: FT_SYNC_TIMEOUT_MS,
      windowsHide: true,
    });
    return { ran: true, source: resolved.source };
  } catch (error) {
    // On Windows PATH installs where `ft.cmd` isn't found directly (and no secrets are in args), fall back once via shell for `ft`.
    if (resolved.source === "path" && process.platform === "win32" && !options.cookies) {
      try {
        await execFileAsync("ft", resolved.args, {
          timeout: FT_SYNC_TIMEOUT_MS,
          windowsHide: true,
          shell: true,
        });
        return { ran: true, source: "path" };
      } catch (inner) {
        return {
          ran: false,
          source: "none",
          note: formatFieldTheoryCliError(inner as { stderr?: unknown; stdout?: unknown; message?: unknown }),
        };
      }
    }
    return {
      ran: false,
      source: resolved.source,
      note: formatFieldTheoryCliError(error as { stderr?: unknown; stdout?: unknown; message?: unknown }),
    };
  }
}

const classifyBatchSchema = z.object({
  items: z.array(
    z.object({
      tweetId: z.string(),
      category: z.enum(BOOKMARK_CATEGORIES),
      summary: z.string(),
      actionHint: z.string(),
    }),
  ),
});

const digestSchema = z.object({
  summary: z.string(),
  nudges: z.array(
    z.object({
      tweetId: z.string(),
      message: z.string(),
    }),
  ),
});

export type BookmarkSyncResult = {
  cliRan: boolean;
  cliWarning?: string;
  imported: number;
  classified: number;
  filteredClutter: number;
  classifier: "jev" | "llm" | "heuristic" | "none";
  totalUnread: number;
  pathUsed: string;
  error?: string;
};

/**
 * Nightly (and manual) Field Theory X Bookmarks sync:
 * 1) Runs `ft sync --no-media` if `ft` is installed (using saved / WebView2 X cookies when available, else Chrome session)
 * 2) Reads bookmarks.jsonl and upserts new rows into XBookmark
 * 3) Runs fast Jev System 1 classification (or System 2 LLM fallback) + builds BOOKMARKS DailyDigest
 */
export async function syncXBookmarks({
  runCli = true,
  reclassify = false,
  range,
  signal,
}: {
  runCli?: boolean;
  reclassify?: boolean;
  range?: SyncRangeInput;
  signal?: AbortSignal;
} = {}): Promise<BookmarkSyncResult> {
  const window = resolveSyncWindow(range, { defaultDays: 14, maxDays: 90 });
  const [settings, timeZone, jevConfig] = await Promise.all([loadSettings(), lastKnownTimeZone(), loadJevConfig()]);
  const jsonlPath = settings.fieldTheoryPath ?? env.DOSSIER_FIELDTHEORY_PATH ?? defaultFieldTheoryPath();

  let cookies: FieldTheoryCookies | null = null;
  if (settings.xCookieCt0Enc && settings.xCookieAuthTokenEnc) {
    try {
      const ct0 = decryptSecret(X_COOKIE_CT0, settings.xCookieCt0Enc).trim();
      const authToken = decryptSecret(X_COOKIE_AUTH_TOKEN, settings.xCookieAuthTokenEnc).trim();
      if (ct0 && authToken) cookies = { ct0, authToken };
    } catch {
      // Fall back to desktop WebView2 or Chrome profile extraction if saved cookies are unreadable.
    }
  }
  if (!cookies && runCli) {
    cookies = await tryReadDesktopXCookies();
  }
  const chromeProfileDirectory = extractChromeProfileDirectory(settings.chromeHistoryPath);

  let cli = runCli
    ? await tryRunFieldTheoryCli({ chromeProfileDirectory, cookies })
    : { ran: false, source: "none" as const };

  // If saved cookies expired/rotated in desktop mode, silently refresh from Almanac's WebView2 store and retry once.
  if (runCli && !cli.ran && cookies && /expired/i.test(cli.note ?? "")) {
    const refreshed = await tryReadDesktopXCookies();
    if (refreshed && (refreshed.ct0 !== cookies.ct0 || refreshed.authToken !== cookies.authToken)) {
      cli = await tryRunFieldTheoryCli({ chromeProfileDirectory, cookies: refreshed });
    }
  }
  const cliWarning = runCli && !cli.ran ? cli.note : undefined;
  let imported = 0;
  let error: string | undefined;

  if (!reclassify || runCli) {
    try {
      await stat(/*turbopackIgnore: true*/ jsonlPath);
      const content = await readFile(/*turbopackIgnore: true*/ jsonlPath, "utf8");
      const allParsed = content
        .split(/\r?\n/)
        .map(parseFieldTheoryLine)
        .filter((item): item is ParsedBookmark => item !== null);

      const parsed = selectBookmarksForSync(allParsed, window);

      const existingIds = new Set(
        (
          await prisma.xBookmark.findMany({
            where: { tweetId: { in: parsed.map((p) => p.tweetId) } },
            select: { tweetId: true },
          })
        ).map((row) => row.tweetId),
      );

      const fresh = parsed.filter((p) => !existingIds.has(p.tweetId));
      for (const item of fresh) {
        await prisma.xBookmark.create({
          data: {
            tweetId: item.tweetId,
            authorHandle: item.authorHandle,
            authorName: item.authorName,
            url: item.url,
            text: item.text,
            bookmarkedAt: item.bookmarkedAt ?? new Date(),
          },
        });
        imported++;
      }
    } catch {
      if (!reclassify) {
        error =
          cliWarning ??
          (cli.source === "bundled"
            ? `Field Theory cache not found at ${jsonlPath}. Save your X cookies in Settings → GitHub & Nightly or sign into X in Chrome, then click Sync Field Theory now.`
            : `Field Theory cache not found at ${jsonlPath}. Install with "npm i -g fieldtheory" and run "ft sync --no-media".`);
      }
    }
  }

  // Classify unclassified bookmarks (or re-classify existing ones on demand)
  let classified = 0;
  let filteredClutter = 0;
  let classifier: BookmarkSyncResult["classifier"] = "none";

  const dateWhere = window.isExplicit
    ? {
        bookmarkedAt: window.hasUpperBound
          ? { gte: window.since, lte: window.until }
          : { gte: window.since },
      }
    : {};

  const targets = await prisma.xBookmark.findMany({
    where: reclassify ? dateWhere : { category: "", ...dateWhere },
    orderBy: { bookmarkedAt: "desc" },
    take: jevConfig.apiKey ? (reclassify ? 150 : 100) : 25,
  });

  if (targets.length > 0 && jevConfig.apiKey) {
    classifier = "jev";
    await mapConcurrent(targets, 8, async (b) => {
      if (signal?.aborted) return;
      try {
        const verdict = await jevClassifyBookmark(
          { author: b.authorHandle || b.authorName, text: b.text, url: b.url },
          { apiKey: jevConfig.apiKey!, model: jevConfig.model, signal },
        );
        const autoArchive = !verdict.useful && b.status === BookmarkStatus.UNREAD;
        await prisma.xBookmark.update({
          where: { id: b.id },
          data: {
            category: verdict.category,
            summary: b.summary || b.text.replace(/\s+/g, " ").trim().slice(0, 140),
            actionHint: verdict.actionHint,
            ...(autoArchive ? { status: BookmarkStatus.DONE } : {}),
          },
        });
        classified++;
        if (autoArchive) filteredClutter++;
      } catch (err) {
        logServerError("x bookmarks jev classify", err);
      }
    });
  } else if (targets.length > 0 && (await isAiConfigured())) {
    classifier = "llm";
    try {
      const provider = await getAiProvider();
      const answer = await provider.complete({
        system: `You classify X (Twitter) bookmarks saved by a software engineer into categories and concise actionable takeaways.
Categories: job (hiring post / role / referral), repo (GitHub repo or open-source project), article (blog/thread to read), tutorial (learning guide/course), tool (dev tool/app), idea (project or career idea), other.
For each item, write a crisp 1-sentence summary and a 2-5 word actionHint (e.g. "Check GitHub repo", "Apply to role", "Read architecture thread").`,
        messages: [
          {
            role: "user",
            content: JSON.stringify(
              targets.map((b) => ({ tweetId: b.tweetId, author: b.authorHandle || b.authorName, text: b.text.slice(0, 600) })),
              null,
              2,
            ),
          },
        ],
        schema: classifyBatchSchema,
        schemaName: "classify_x_bookmarks",
        creativity: "FAITHFUL",
        effort: "low",
        signal,
      });

      for (const item of answer.items) {
        const res = await prisma.xBookmark.updateMany({
          where: { tweetId: item.tweetId },
          data: {
            category: item.category,
            summary: item.summary.trim(),
            actionHint: item.actionHint.trim(),
          },
        });
        classified += res.count;
      }
    } catch (err) {
      logServerError("x bookmarks ai classify", err);
    }
  } else if (targets.length > 0) {
    classifier = "heuristic";
    // Lightweight heuristic fallback when neither Jev nor System 2 AI is configured yet
    for (const b of targets) {
      const lower = b.text.toLowerCase();
      const category =
        /\b(hiring|we're hiring|looking for|apply|job opening|dm me|referral)\b/.test(lower)
          ? "job"
          : /github\.com\//.test(lower)
            ? "repo"
            : /\b(tutorial|course|guide|roadmap|learn)\b/.test(lower)
              ? "tutorial"
              : "article";
      const actionHint = category === "job" ? "Review hiring post" : category === "repo" ? "Check GitHub repo" : "Give it a read";
      await prisma.xBookmark.update({
        where: { id: b.id },
        data: { category, summary: b.text.replace(/\s+/g, " ").slice(0, 140), actionHint },
      });
      classified++;
    }
  }

  // Wake up expired snoozes
  await prisma.xBookmark.updateMany({
    where: { status: BookmarkStatus.SNOOZED, snoozedUntil: { lte: new Date() } },
    data: { status: BookmarkStatus.UNREAD, snoozedUntil: null },
  });

  // Build today's BOOKMARKS DailyDigest with smart nudges
  const weekAgo = new Date(Date.now() - 7 * 86_400_000);
  const [unread, savedThisWeek] = await Promise.all([
    prisma.xBookmark.findMany({
      where: { status: BookmarkStatus.UNREAD },
      orderBy: { bookmarkedAt: "desc" },
      take: 20,
    }),
    prisma.xBookmark.count({ where: { bookmarkedAt: { gte: weekAgo } } }),
  ]);

  let summary =
    unread.length === 0
      ? error ?? "All caught up on your X bookmarks."
      : `You saved ${savedThisWeek} ${savedThisWeek === 1 ? "thing" : "things"} this week (${unread.length} unread waiting for review).`;

  let nudges = unread.slice(0, 4).map((b) => ({
    tweetId: b.tweetId,
    id: b.id,
    category: b.category || "article",
    author: b.authorHandle || b.authorName,
    url: b.url,
    message: b.summary || b.text.slice(0, 120),
    actionHint: b.actionHint || "Review bookmark",
  }));

  if (unread.length > 0 && (await isAiConfigured())) {
    try {
      const provider = await getAiProvider();
      const answer = await provider.complete({
        system:
          "You write a friendly, concise morning nudge digest for a developer's saved X bookmarks (e.g., 'You saved 7 things this week — check repo X you saved 3 days ago or apply to the backend role from @handle'). Pick the 3–4 highest-value unread bookmarks to nudge.",
        messages: [
          {
            role: "user",
            content: JSON.stringify(
              {
                savedThisWeek,
                unread: unread.slice(0, 12).map((b) => ({
                  tweetId: b.tweetId,
                  author: b.authorHandle,
                  category: b.category,
                  summary: b.summary || b.text.slice(0, 200),
                  bookmarkedAt: b.bookmarkedAt?.toISOString(),
                })),
              },
              null,
              2,
            ),
          },
        ],
        schema: digestSchema,
        schemaName: "x_bookmarks_nudge_digest",
        creativity: "BALANCED",
        effort: "low",
        signal,
      });
      summary = answer.summary.trim() || summary;
      const byTweetId = new Map(unread.map((b) => [b.tweetId, b]));
      const mapped = answer.nudges
        .map((n) => {
          const row = byTweetId.get(n.tweetId);
          if (!row) return null;
          return {
            tweetId: row.tweetId,
            id: row.id,
            category: row.category || "article",
            author: row.authorHandle || row.authorName,
            url: row.url,
            message: n.message.trim(),
            actionHint: row.actionHint || "Review",
          };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null);
      if (mapped.length > 0) nudges = mapped;
    } catch (err) {
      logServerError("x bookmarks ai digest", err);
    }
  }

  const today = dayOf(new Date(), timeZone);
  await prisma.dailyDigest.upsert({
    where: { day_kind: { day: today, kind: DigestKind.BOOKMARKS } },
    create: {
      day: today,
      kind: DigestKind.BOOKMARKS,
      summary,
      bullets: { nudges },
      meta: {
        savedThisWeek,
        unreadCount: unread.length,
        hiringCount: unread.filter((b) => b.category === "job").length,
        filteredClutter,
        classifier,
        cliRan: cli.ran,
        cliWarning: cliWarning ?? null,
        pathUsed: jsonlPath,
        error: error ?? null,
      },
      generatedAt: new Date(),
    },
    update: {
      summary,
      bullets: { nudges },
      meta: {
        savedThisWeek,
        unreadCount: unread.length,
        hiringCount: unread.filter((b) => b.category === "job").length,
        filteredClutter,
        classifier,
        cliRan: cli.ran,
        cliWarning: cliWarning ?? null,
        pathUsed: jsonlPath,
        error: error ?? null,
      },
      generatedAt: new Date(),
    },
  });

  return { cliRan: cli.ran, cliWarning, imported, classified, filteredClutter, classifier, totalUnread: unread.length, pathUsed: jsonlPath, error };
}
