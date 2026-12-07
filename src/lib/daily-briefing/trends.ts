import "server-only";

import { perDay } from "@/components/charts";
import { BookmarkStatus, ColdEmailStatus, DigestKind, EmailDirection } from "@/generated/prisma/enums";
import { prisma } from "@/lib/prisma";

/** Fortnight of daily counts, oldest first; the last 7 are "this week". */
export const TREND_DAYS = 14;

export type Trends = {
  sent: number[];
  commits: number[];
  usefulEmails: number[];
  bookmarksAdded: number[];
  goals: { done: number; total: number };
  bookmarks: Record<BookmarkStatus, number>;
  outreach: Record<ColdEmailStatus, number>;
};

/** Counts behind the dashboard tiles and each screen's picture. Only dates are read, never bodies. */
export async function loadTrends(timeZone?: string, now = new Date()): Promise<Trends> {
  const since = new Date(now.getTime() - TREND_DAYS * 86_400_000);
  const [sent, emails, bookmarksAdded, digests, goalsDone, goalsTotal, bookmarkGroups, outreachGroups] = await Promise.all([
    prisma.application.findMany({ where: { sentAt: { gte: since } }, select: { sentAt: true } }),
    prisma.emailMessage.findMany({
      where: { direction: EmailDirection.INCOMING, sentAt: { gte: since }, OR: [{ useful: true }, { applicationId: { not: null } }, { coldEmailId: { not: null } }] },
      select: { sentAt: true },
    }),
    prisma.xBookmark.findMany({ where: { OR: [{ bookmarkedAt: { gte: since } }, { bookmarkedAt: null, createdAt: { gte: since } }] }, select: { bookmarkedAt: true, createdAt: true } }),
    prisma.dailyDigest.findMany({ where: { kind: DigestKind.WORK }, orderBy: { day: "desc" }, take: TREND_DAYS, select: { day: true, meta: true } }),
    prisma.learningGoal.count({ where: { done: true } }),
    prisma.learningGoal.count(),
    prisma.xBookmark.groupBy({ by: ["status"], _count: true }),
    prisma.coldEmail.groupBy({ by: ["status"], _count: true }),
  ]);

  // Commits come from each day's work digest, keyed YYYY-MM-DD in the user's zone.
  const commitsByDay = new Map(
    digests.map((d) => {
      const meta = (d.meta ?? {}) as { officeCommits?: number; personalCommits?: number };
      return [d.day, (meta.officeCommits ?? 0) + (meta.personalCommits ?? 0)];
    }),
  );
  const dayKeys = Array.from({ length: TREND_DAYS }, (_, i) =>
    new Date(now.getTime() - (TREND_DAYS - 1 - i) * 86_400_000).toLocaleDateString("en-CA", { timeZone }),
  );

  const tally = <K extends string>(keys: K[], groups: { status: K; _count: number }[]) =>
    Object.fromEntries(keys.map((k) => [k, groups.find((g) => g.status === k)?._count ?? 0])) as Record<K, number>;

  return {
    sent: perDay(sent.map((a) => a.sentAt), TREND_DAYS, timeZone, now),
    commits: dayKeys.map((k) => commitsByDay.get(k) ?? 0),
    usefulEmails: perDay(emails.map((m) => m.sentAt), TREND_DAYS, timeZone, now),
    bookmarksAdded: perDay(bookmarksAdded.map((b) => b.bookmarkedAt ?? b.createdAt), TREND_DAYS, timeZone, now),
    goals: { done: goalsDone, total: goalsTotal },
    bookmarks: tally(Object.values(BookmarkStatus), bookmarkGroups),
    outreach: tally(Object.values(ColdEmailStatus), outreachGroups),
  };
}
