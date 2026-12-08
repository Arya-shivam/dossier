import "server-only";

import { ApplicationStatus, DigestKind, EmailDirection } from "@/generated/prisma/enums";
import { prisma } from "@/lib/prisma";

export type ShowcaseApplication = {
  id: string;
  company: string;
  role: string;
  status: ApplicationStatus;
  location: string;
  updatedAt: string;
};

export type ShowcaseBarPoint = {
  label: string;
  value: number;
  detail: string;
};

export type DashboardShowcaseData = {
  totalApplications: number;
  recentApplications: ShowcaseApplication[];
  /** 12 recent weeks (oldest -> newest) of combined career & work activity */
  weeklyBars: ShowcaseBarPoint[];
  /** 12 recent months (oldest -> newest) of combined career & work activity */
  monthlyBars: ShowcaseBarPoint[];
  /** 12 recent weeks of cumulative/momentum score (applications + emails + commits) */
  weeklyMomentum: ShowcaseBarPoint[];
  /** 12 recent months of applications + useful replies */
  monthlyMomentum: ShowcaseBarPoint[];
  /** 112 days (16 weeks x 7 days) of daily activity counts for the purple heatmap */
  heatmapDays: { date: string; count: number }[];
  heatmapMonths: { label: string; col: number }[];
  heatmapTotal: number;
  heatmapDeltaPct: number | null;
  peakDayCount: number;
  activeDays: number;
  topStreak: number;
  sentTotal: number;
};

const DAY_MS = 86_400_000;
const HEATMAP_WEEKS = 16;
const HEATMAP_DAYS = HEATMAP_WEEKS * 7; // 112 days (~3.7 months, crisp 16-col grid)

function dateKey(date: Date, timeZone?: string): string {
  return date.toLocaleDateString("en-CA", { timeZone });
}

function monthShort(date: Date, timeZone?: string): string {
  return date.toLocaleDateString("en-US", { month: "short", timeZone });
}

function shortDay(date: Date, timeZone?: string): string {
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone });
}

/** Loads real Almanac data formatted for the BoardUI-inspired dashboard Bento cards. */
export async function loadDashboardShowcase(timeZone?: string, now = new Date()): Promise<DashboardShowcaseData> {
  const yearAgo = new Date(now.getTime() - 365 * DAY_MS);

  const [recentApps, totalApplications, sentApps, emails, bookmarks, digests] = await Promise.all([
    prisma.application.findMany({
      where: { archivedAt: null, awaitingReview: false },
      orderBy: { updatedAt: "desc" },
      take: 16,
      select: {
        id: true,
        company: true,
        role: true,
        title: true,
        status: true,
        location: true,
        updatedAt: true,
      },
    }),
    prisma.application.count({ where: { archivedAt: null, awaitingReview: false } }),
    prisma.application.findMany({
      where: { awaitingReview: false, createdAt: { gte: yearAgo } },
      select: { createdAt: true, sentAt: true },
    }),
    prisma.emailMessage.findMany({
      where: {
        direction: EmailDirection.INCOMING,
        sentAt: { gte: yearAgo },
        OR: [{ useful: true }, { applicationId: { not: null } }, { coldEmailId: { not: null } }],
      },
      select: { sentAt: true },
    }),
    prisma.xBookmark.findMany({
      where: { createdAt: { gte: yearAgo } },
      select: { bookmarkedAt: true, createdAt: true },
    }),
    prisma.dailyDigest.findMany({
      where: { kind: DigestKind.WORK },
      orderBy: { day: "desc" },
      take: 365,
      select: { day: true, meta: true },
    }),
  ]);

  const dailyTotals = new Map<string, number>();
  const bump = (key: string, amount = 1) => {
    if (!key || amount <= 0) return;
    dailyTotals.set(key, (dailyTotals.get(key) ?? 0) + amount);
  };

  for (const app of sentApps) {
    bump(dateKey(app.sentAt ?? app.createdAt, timeZone), 1);
  }
  for (const email of emails) {
    if (email.sentAt) bump(dateKey(email.sentAt, timeZone), 1);
  }
  for (const bm of bookmarks) {
    bump(dateKey(bm.bookmarkedAt ?? bm.createdAt, timeZone), 1);
  }
  for (const d of digests) {
    const meta = (d.meta ?? {}) as { officeCommits?: number; personalCommits?: number };
    const commits = (meta.officeCommits ?? 0) + (meta.personalCommits ?? 0);
    if (commits > 0) bump(d.day, commits);
  }

  // 12 weekly buckets (oldest -> newest)
  const weeklyBars: ShowcaseBarPoint[] = [];
  const weeklyMomentum: ShowcaseBarPoint[] = [];
  for (let w = 11; w >= 0; w--) {
    const end = new Date(now.getTime() - w * 7 * DAY_MS);
    const start = new Date(end.getTime() - 6 * DAY_MS);
    let total = 0;
    let appsAndMail = 0;
    for (let d = 0; d < 7; d++) {
      const k = dateKey(new Date(start.getTime() + d * DAY_MS), timeZone);
      total += dailyTotals.get(k) ?? 0;
    }
    for (const app of sentApps) {
      const t = (app.sentAt ?? app.createdAt).getTime();
      if (t >= start.getTime() && t <= end.getTime()) appsAndMail += 1;
    }
    for (const email of emails) {
      if (!email.sentAt) continue;
      const t = email.sentAt.getTime();
      if (t >= start.getTime() && t <= end.getTime()) appsAndMail += 1;
    }
    weeklyBars.push({
      label: shortDay(start, timeZone),
      value: total,
      detail: `${shortDay(start, timeZone)} – ${shortDay(end, timeZone)}`,
    });
    weeklyMomentum.push({
      label: shortDay(start, timeZone),
      value: appsAndMail > 0 ? appsAndMail : total,
      detail: `${shortDay(start, timeZone)} – ${shortDay(end, timeZone)}`,
    });
  }

  // 12 monthly buckets (oldest -> newest)
  const monthlyBars: ShowcaseBarPoint[] = [];
  const monthlyMomentum: ShowcaseBarPoint[] = [];
  for (let m = 11; m >= 0; m--) {
    const ref = new Date(now.getFullYear(), now.getMonth() - m, 1);
    const ym = `${ref.getFullYear()}-${String(ref.getMonth() + 1).padStart(2, "0")}`;
    let total = 0;
    for (const [k, count] of dailyTotals.entries()) {
      if (k.startsWith(ym)) total += count;
    }
    let appsAndMail = 0;
    for (const app of sentApps) {
      if (dateKey(app.sentAt ?? app.createdAt, timeZone).startsWith(ym)) appsAndMail += 1;
    }
    for (const email of emails) {
      if (email.sentAt && dateKey(email.sentAt, timeZone).startsWith(ym)) appsAndMail += 1;
    }
    const label = monthShort(ref, timeZone);
    monthlyBars.push({ label, value: total, detail: `${label} ${ref.getFullYear()}` });
    monthlyMomentum.push({
      label,
      value: appsAndMail > 0 ? appsAndMail : total,
      detail: `${label} ${ref.getFullYear()}`,
    });
  }

  // 16-week daily purple heatmap
  const heatmapDays: { date: string; count: number }[] = [];
  const heatmapMonths: { label: string; col: number }[] = [];
  let lastMonth = "";
  let heatmapTotal = 0;
  let peakDayCount = 0;
  let activeDays = 0;
  let currentStreak = 0;
  let topStreak = 0;

  for (let i = HEATMAP_DAYS - 1; i >= 0; i--) {
    const day = new Date(now.getTime() - i * DAY_MS);
    const key = dateKey(day, timeZone);
    const count = dailyTotals.get(key) ?? 0;
    const idx = HEATMAP_DAYS - 1 - i;
    const col = Math.floor(idx / 7);
    const mon = monthShort(day, timeZone);
    if (mon !== lastMonth && idx % 7 === 0) {
      heatmapMonths.push({ label: mon, col });
      lastMonth = mon;
    }
    heatmapDays.push({ date: key, count });
    heatmapTotal += count;
    if (count > peakDayCount) peakDayCount = count;
    if (count > 0) {
      activeDays += 1;
      currentStreak += 1;
      if (currentStreak > topStreak) topStreak = currentStreak;
    } else {
      currentStreak = 0;
    }
  }

  // Recent 28d vs previous 28d delta
  const recent28 = heatmapDays.slice(-28).reduce((acc, d) => acc + d.count, 0);
  const prev28 = heatmapDays.slice(-56, -28).reduce((acc, d) => acc + d.count, 0);
  const heatmapDeltaPct =
    prev28 > 0 ? Number((((recent28 - prev28) / prev28) * 100).toFixed(1)) : recent28 > 0 ? 100 : null;

  return {
    totalApplications,
    recentApplications: recentApps.map((app) => ({
      id: app.id,
      company: app.company.trim() || "Untitled company",
      role: app.role.trim() || app.title.trim() || "Untitled role",
      status: app.status,
      location: app.location?.trim() ?? "",
      updatedAt: app.updatedAt.toISOString(),
    })),
    weeklyBars,
    monthlyBars,
    weeklyMomentum,
    monthlyMomentum,
    heatmapDays,
    heatmapMonths,
    heatmapTotal,
    heatmapDeltaPct,
    peakDayCount,
    activeDays,
    topStreak,
    sentTotal: sentApps.filter((a) => a.sentAt !== null).length,
  };
}
