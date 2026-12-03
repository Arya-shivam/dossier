import "server-only";

import { z } from "zod";

import { DigestKind } from "@/generated/prisma/enums";
import { getAiProvider } from "@/lib/ai";
import { isAiConfigured } from "@/lib/ai/config";
import { jevClassifyLearningVisit, loadJevConfig, mapConcurrent } from "@/lib/ai/jev";
import { dayOf } from "@/lib/calendar-view";
import { env } from "@/lib/env";
import { logServerError } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import { loadSettings } from "@/lib/settings-data";
import { resolveSyncWindow, type SyncRangeInput } from "@/lib/sync-range";
import { lastKnownTimeZone } from "@/lib/time-zone";

import { readChromeLearningHistory, type ChromeVisit } from "./chrome-history";

const learningDigestSchema = z.object({
  summary: z.string(),
  studyHighlights: z.array(z.string()),
  usefulYoutubeUrls: z.array(z.string()),
  suggestedNextStep: z.string(),
});

export type LearningSyncResult = {
  available: boolean;
  youtubeCount: number;
  vaultCount: number;
  scannedCount: number;
  filteredNoise: number;
  windowLabel: string;
  error?: string;
};

/**
 * Reads local Chrome History (YouTube + Learning Vault sites + optional Jev auto-discovered tech pages over the selected window),
 * filters out entertainment/clutter via Jev System 1 (and/or System 2 LLM), combines with weekly goals,
 * and stores today's LEARNING DailyDigest.
 */
export async function syncLearningHistory({
  signal,
  range,
}: {
  signal?: AbortSignal;
  range?: SyncRangeInput;
} = {}): Promise<LearningSyncResult> {
  const window = resolveSyncWindow(range, { defaultDays: 7, maxDays: 90 });
  const [settings, resources, goals, timeZone, jevConfig] = await Promise.all([
    loadSettings(),
    prisma.learningResource.findMany({ orderBy: { createdAt: "asc" } }),
    prisma.learningGoal.findMany({ where: { done: false }, orderBy: [{ sort: "asc" }, { createdAt: "desc" }], take: 10 }),
    lastKnownTimeZone(),
    loadJevConfig(),
  ]);

  const historyPath = settings.chromeHistoryPath ?? env.DOSSIER_CHROME_HISTORY_PATH ?? null;
  const read = await readChromeLearningHistory({
    historyPath,
    vaultDomains: resources.map((r) => ({ domain: r.domain, topic: r.topic })),
    sinceMs: window.since.getTime(),
    untilMs: window.hasUpperBound ? window.until.getTime() : undefined,
    includeGeneralCandidates: Boolean(jevConfig.apiKey),
  });

  const youtubeVisits = read.visits.filter((v) => v.kind === "youtube");
  const manualVaultVisits = read.visits.filter((v) => v.kind === "vault");
  const generalWebVisits = read.visits.filter((v) => v.kind === "web");

  let filteredYoutube: ChromeVisit[] = youtubeVisits;
  let studyPages: ChromeVisit[] = manualVaultVisits;
  let filteredNoise = 0;

  // System 1 fast pass via Jev: filter entertainment YouTube videos & discover real tech/docs reading
  if (jevConfig.apiKey && (youtubeVisits.length > 0 || generalWebVisits.length > 0)) {
    const [ytResults, webResults] = await Promise.all([
      mapConcurrent(youtubeVisits.slice(0, 35), 8, async (visit) => {
        if (signal?.aborted) return { visit, keep: true, topic: visit.topic };
        try {
          const verdict = await jevClassifyLearningVisit(
            { kind: "youtube", title: visit.title, domain: visit.domain, url: visit.url },
            { apiKey: jevConfig.apiKey!, model: jevConfig.model, signal },
          );
          return { visit, keep: verdict.isLearning, topic: verdict.topic };
        } catch (err) {
          logServerError("learning jev youtube classify", err);
          return { visit, keep: true, topic: visit.topic };
        }
      }),
      mapConcurrent(generalWebVisits.slice(0, 35), 8, async (visit) => {
        if (signal?.aborted) return { visit, keep: false, topic: undefined };
        try {
          const verdict = await jevClassifyLearningVisit(
            { kind: "web", title: visit.title, domain: visit.domain, url: visit.url },
            { apiKey: jevConfig.apiKey!, model: jevConfig.model, signal },
          );
          return { visit, keep: verdict.isLearning, topic: verdict.topic };
        } catch (err) {
          logServerError("learning jev web classify", err);
          return { visit, keep: false, topic: undefined };
        }
      }),
    ]);

    filteredYoutube = ytResults
      .filter((r) => r.keep)
      .map((r) => ({ ...r.visit, topic: r.topic || r.visit.topic }));
    filteredNoise += ytResults.filter((r) => !r.keep).length;

    const discoveredStudyPages = webResults
      .filter((r) => r.keep)
      .map((r) => ({ ...r.visit, topic: r.topic || "Study" }));
    filteredNoise += webResults.filter((r) => !r.keep).length;

    studyPages = [...manualVaultVisits, ...discoveredStudyPages];
  }

  let studyHighlights: string[] = [
    ...studyPages.slice(0, 6).map((v) => `${v.topic ? `[${v.topic}] ` : ""}${v.title} (${v.domain})`),
    ...filteredYoutube.slice(0, 6).map((v) => `${v.topic ? `[${v.topic}] ` : ""}YouTube: ${v.title}`),
  ];
  let suggestedNextStep = goals[0] ? `Continue weekly goal: ${goals[0].title}` : "Add a weekly focus goal in Learning.";
  let summary = !read.available
    ? `Chrome history unavailable (${read.error ?? "not found"}). Showing your manual weekly goals.`
    : studyPages.length === 0 && filteredYoutube.length === 0
      ? resources.length === 0 && !jevConfig.apiKey
        ? `Scanned ${read.scannedCount} Chrome visits (${window.label}) — 0 YouTube watch videos found, and your Learning Vault has no websites added yet. Add study sites below or connect Jev in Settings → AI provider for automatic study detection.`
        : `Scanned ${read.scannedCount} Chrome visits (${window.label}) — no study videos or learning pages matched${filteredNoise > 0 ? ` (${filteredNoise} non-study items filtered out by Jev)` : ""}.`
      : `Over ${window.label}: ${studyPages.length} study ${studyPages.length === 1 ? "page" : "pages"} and ${filteredYoutube.length} study YouTube ${filteredYoutube.length === 1 ? "video" : "videos"}${filteredNoise > 0 ? ` (${filteredNoise} clutter items filtered by Jev)` : ""} from ${read.scannedCount} Chrome visits.`;

  if ((studyPages.length > 0 || filteredYoutube.length > 0) && (await isAiConfigured())) {
    try {
      const provider = await getAiProvider();
      const answer = await provider.complete({
        system: `You summarize a software engineer's self-study over ${window.label} from Chrome history (YouTube watch history + study websites) and active weekly learning goals.
- Keep ONLY genuine learning/tech/career/engineering YouTube videos in usefulYoutubeUrls (drop music, vlogs, comedy, gaming, sports, random entertainment).
- Write a crisp 1–2 sentence summary of what they actually studied this week.
- Return 2–6 concise studyHighlights bullets.
- Give one concrete suggestedNextStep connected to their weekly goals.`,
        messages: [
          {
            role: "user",
            content: JSON.stringify(
              {
                weeklyGoals: goals.map((g) => ({ title: g.title, topic: g.topic })),
                vaultPages: studyPages.slice(0, 20).map((v) => ({ title: v.title, domain: v.domain, topic: v.topic, url: v.url })),
                youtubeVideos: filteredYoutube.slice(0, 20).map((v) => ({ title: v.title, topic: v.topic, url: v.url })),
              },
              null,
              2,
            ),
          },
        ],
        schema: learningDigestSchema,
        schemaName: "daily_learning_summary",
        creativity: "FAITHFUL",
        effort: "low",
        signal,
      });

      const keepUrls = new Set(answer.usefulYoutubeUrls);
      if (keepUrls.size > 0 || filteredYoutube.length > 0) {
        filteredYoutube = filteredYoutube.filter((v) => keepUrls.has(v.url));
      }
      summary = answer.summary.trim() || summary;
      if (answer.studyHighlights.length > 0) studyHighlights = answer.studyHighlights;
      if (answer.suggestedNextStep.trim()) suggestedNextStep = answer.suggestedNextStep.trim();
    } catch (error) {
      logServerError("learning ai summary", error);
    }
  }

  const today = dayOf(new Date(), timeZone);
  await prisma.dailyDigest.upsert({
    where: { day_kind: { day: today, kind: DigestKind.LEARNING } },
    create: {
      day: today,
      kind: DigestKind.LEARNING,
      summary,
      bullets: {
        studyHighlights,
        suggestedNextStep,
        youtube: filteredYoutube.slice(0, 15),
        vaultPages: studyPages.slice(0, 15),
      },
      meta: {
        available: read.available,
        pathUsed: read.pathUsed,
        scannedCount: read.scannedCount,
        youtubeCount: filteredYoutube.length,
        vaultCount: studyPages.length,
        filteredNoise,
        openGoals: goals.length,
        error: read.error ?? null,
      },
      generatedAt: new Date(),
    },
    update: {
      summary,
      bullets: {
        studyHighlights,
        suggestedNextStep,
        youtube: filteredYoutube.slice(0, 15),
        vaultPages: studyPages.slice(0, 15),
      },
      meta: {
        available: read.available,
        pathUsed: read.pathUsed,
        scannedCount: read.scannedCount,
        youtubeCount: filteredYoutube.length,
        vaultCount: studyPages.length,
        filteredNoise,
        openGoals: goals.length,
        error: read.error ?? null,
      },
      generatedAt: new Date(),
    },
  });

  return {
    available: read.available,
    youtubeCount: filteredYoutube.length,
    vaultCount: studyPages.length,
    scannedCount: read.scannedCount,
    filteredNoise,
    windowLabel: window.label,
    error: read.error,
  };
}
