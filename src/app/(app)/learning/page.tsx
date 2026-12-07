import type { Metadata } from "next";
import { Suspense } from "react";

import { DigestKind } from "@/generated/prisma/enums";
import { defaultChromeHistoryPath, listChromeProfiles, type ChromeVisit } from "@/lib/learning/chrome-history";
import { prisma } from "@/lib/prisma";
import { loadSettings } from "@/lib/settings-data";

import { LearningScreen } from "./learning-screen";
import { LearningOverview, OverviewSkeleton } from "../overviews";

export const metadata: Metadata = { title: "Learning" };

export default async function LearningPage() {
  const [digestRow, goals, resources, settings, chromeProfiles] = await Promise.all([
    prisma.dailyDigest.findFirst({ where: { kind: DigestKind.LEARNING }, orderBy: { day: "desc" } }),
    prisma.learningGoal.findMany({ orderBy: [{ done: "asc" }, { sort: "asc" }, { createdAt: "desc" }] }),
    prisma.learningResource.findMany({ orderBy: { createdAt: "asc" } }),
    loadSettings(),
    listChromeProfiles(),
  ]);

  const bullets = (digestRow?.bullets ?? {}) as {
    studyHighlights?: string[];
    suggestedNextStep?: string;
    youtube?: ChromeVisit[];
    vaultPages?: ChromeVisit[];
  };
  const meta = (digestRow?.meta ?? {}) as {
    available?: boolean;
    chromePath?: string | null;
    error?: string | null;
  };

  const digest = digestRow
    ? {
        day: digestRow.day,
        summary: digestRow.summary,
        generatedAt: digestRow.generatedAt.toISOString(),
        studyHighlights: bullets.studyHighlights ?? [],
        suggestedNextStep: bullets.suggestedNextStep ?? "",
        youtube: bullets.youtube ?? [],
        vaultPages: bullets.vaultPages ?? [],
        available: meta.available ?? true,
        chromePath: meta.chromePath ?? null,
        error: meta.error ?? null,
      }
    : null;

  return (
    <LearningScreen
      overview={
        <Suspense fallback={<OverviewSkeleton count={1} />}>
          <LearningOverview />
        </Suspense>
      }
      digest={digest}
      chromeProfiles={chromeProfiles}
      selectedChromePath={settings.chromeHistoryPath ?? defaultChromeHistoryPath()}
      goals={goals.map((g) => ({
        id: g.id,
        title: g.title,
        topic: g.topic,
        done: g.done,
      }))}
      resources={resources.map((r) => ({
        id: r.id,
        name: r.name,
        url: r.url,
        domain: r.domain,
        topic: r.topic,
        notes: r.notes,
      }))}
    />
  );
}
