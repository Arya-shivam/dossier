import type { Metadata } from "next";
import { Suspense } from "react";

import { DigestKind } from "@/generated/prisma/enums";
import type { RepoActivity } from "@/lib/github/sync";
import { prisma } from "@/lib/prisma";

import { WorkScreen } from "./work-screen";
import { OverviewSkeleton, WorkOverview } from "../overviews";

export const metadata: Metadata = { title: "Work (GitHub)" };

export default async function WorkPage() {
  const [accounts, latestDigest] = await Promise.all([
    prisma.gitHubAccount.findMany({
      orderBy: { createdAt: "asc" },
      include: { repos: { orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }] } },
    }),
    prisma.dailyDigest.findFirst({
      where: { kind: DigestKind.WORK },
      orderBy: { day: "desc" },
    }),
  ]);

  const bullets = (latestDigest?.bullets ?? {}) as {
    officeHighlights?: string[];
    personalHighlights?: string[];
    attentionItems?: string[];
    repos?: RepoActivity[];
  };
  const meta = (latestDigest?.meta ?? {}) as {
    officeCommits?: number;
    personalCommits?: number;
    openPrs?: number;
    openIssues?: number;
  };

  return (
    <WorkScreen
      overview={
        <Suspense fallback={<OverviewSkeleton wide />}>
          <WorkOverview />
        </Suspense>
      }
      accounts={accounts.map((a) => ({
        id: a.id,
        username: a.username,
        defaultArea: a.defaultArea,
        lastSyncAt: a.lastSyncAt?.toISOString() ?? null,
        syncProblem: a.syncProblem,
        repos: a.repos.map((r) => ({
          id: r.id,
          fullName: r.fullName,
          area: r.area,
          pinned: r.pinned,
          nextStep: r.nextStep,
        })),
      }))}
      digest={
        latestDigest
          ? {
              day: latestDigest.day,
              summary: latestDigest.summary,
              generatedAt: latestDigest.generatedAt.toISOString(),
              officeHighlights: bullets.officeHighlights ?? [],
              personalHighlights: bullets.personalHighlights ?? [],
              attentionItems: bullets.attentionItems ?? [],
              repos: bullets.repos ?? [],
              officeCommits: meta.officeCommits ?? 0,
              personalCommits: meta.personalCommits ?? 0,
              openPrs: meta.openPrs ?? 0,
              openIssues: meta.openIssues ?? 0,
            }
          : null
      }
    />
  );
}
