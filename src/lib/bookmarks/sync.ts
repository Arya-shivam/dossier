import "server-only";

import { execFile } from "node:child_process";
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
import { env } from "@/lib/env";
import { logServerError } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import { loadSettings } from "@/lib/settings-data";
import { lastKnownTimeZone } from "@/lib/time-zone";

const execFileAsync = promisify(execFile);

export const BOOKMARK_CATEGORIES = ["job", "repo", "article", "tutorial", "tool", "idea", "other"] as const;

export function defaultFieldTheoryPath(): string {
  return path.join(os.homedir(), ".fieldtheory", "bookmarks", "bookmarks.jsonl");
}

type ParsedBookmark = {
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

  const dateRaw = raw.bookmarked_at ?? raw.bookmarkedAt ?? raw.created_at ?? raw.createdAt ?? raw.timestamp;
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

/** Runs `ft sync --no-media` if the Field Theory CLI is installed on PATH. */
async function tryRunFieldTheoryCli(): Promise<{ ran: boolean; note?: string }> {
  const cmd = process.platform === "win32" ? "ft.cmd" : "ft";
  try {
    await execFileAsync(cmd, ["sync", "--no-media"], { timeout: 90_000, windowsHide: true });
    return { ran: true };
  } catch (error) {
    // Fallback to plain `ft` on Windows if `.cmd` wasn't found.
    if (process.platform === "win32") {
      try {
        await execFileAsync("ft", ["sync", "--no-media"], { timeout: 90_000, windowsHide: true, shell: true });
        return { ran: true };
      } catch (inner) {
        return { ran: false, note: inner instanceof Error ? inner.message : "ft CLI not found" };
      }
    }
    return { ran: false, note: error instanceof Error ? error.message : "ft CLI not found" };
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
 * 1) Runs `ft sync --no-media` if `ft` is installed
 * 2) Reads bookmarks.jsonl and upserts new rows into XBookmark
 * 3) Runs fast Jev System 1 classification (or System 2 LLM fallback) + builds BOOKMARKS DailyDigest
 */
export async function syncXBookmarks({
  runCli = true,
  reclassify = false,
  signal,
}: {
  runCli?: boolean;
  reclassify?: boolean;
  signal?: AbortSignal;
} = {}): Promise<BookmarkSyncResult> {
  const [settings, timeZone, jevConfig] = await Promise.all([loadSettings(), lastKnownTimeZone(), loadJevConfig()]);
  const jsonlPath = settings.fieldTheoryPath ?? env.DOSSIER_FIELDTHEORY_PATH ?? defaultFieldTheoryPath();

  const cli = runCli ? await tryRunFieldTheoryCli() : { ran: false };
  let imported = 0;
  let error: string | undefined;

  if (!reclassify || runCli) {
    try {
      await stat(/*turbopackIgnore: true*/ jsonlPath);
      const content = await readFile(/*turbopackIgnore: true*/ jsonlPath, "utf8");
      const parsed = content
        .split(/\r?\n/)
        .map(parseFieldTheoryLine)
        .filter((item): item is ParsedBookmark => item !== null)
        .slice(-250); // Keep most recent 250 lines per sync pass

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
        error = `Field Theory cache not found at ${jsonlPath}. Install with "npm i -g fieldtheory" and run "ft sync --no-media".`;
      }
    }
  }

  // Classify unclassified bookmarks (or re-classify existing ones on demand)
  let classified = 0;
  let filteredClutter = 0;
  let classifier: BookmarkSyncResult["classifier"] = "none";

  const targets = await prisma.xBookmark.findMany({
    where: reclassify ? {} : { category: "" },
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
        cliRan: cli.ran,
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
        pathUsed: jsonlPath,
        error: error ?? null,
      },
      generatedAt: new Date(),
    },
  });

  return { cliRan: cli.ran, imported, classified, filteredClutter, classifier, totalUnread: unread.length, pathUsed: jsonlPath, error };
}
