import "server-only";

import { AgentCandidateStatus, BookmarkStatus, ColdEmailStatus, DigestKind, EmailDirection } from "@/generated/prisma/enums";
import { prisma } from "@/lib/prisma";
import { loadSettings } from "@/lib/settings-data";

export type MorningBriefingData = {
  lastNightlyRunAt: string | null;
  nightlyCronHour: number;
  nightlyProblem: string | null;
  work: {
    accountCount: number;
    day: string | null;
    summary: string;
    officeHighlights: string[];
    personalHighlights: string[];
    attentionItems: string[];
    officeCommits: number;
    personalCommits: number;
    openPrs: number;
    openIssues: number;
  };
  email: {
    gmailAccountCount: number;
    summary: string;
    spamRescuedCount: number;
    usefulEmails: {
      id: string;
      from: string;
      subject: string;
      summary: string;
      category: string;
      fromSpam: boolean;
      accountEmail: string | null;
      applicationId: string | null;
      sentAt: string;
    }[];
  };
  outreach: {
    repliedCount: number;
    dueFollowUps: { id: string; toName: string; toEmail: string; company: string; subject: string; followUpAt: string }[];
    recentReplies: { id: string; toName: string; toEmail: string; company: string; subject: string; repliedAt: string | null }[];
  };
  dailyJobs: {
    id: string;
    title: string;
    company: string;
    score: number;
    url: string;
  }[];
  learning: {
    summary: string;
    studyHighlights: string[];
    suggestedNextStep: string;
    openGoals: { id: string; title: string; topic: string; done: boolean }[];
    vault: { id: string; name: string; url: string; domain: string; topic: string }[];
  };
  bookmarks: {
    summary: string;
    unreadCount: number;
    hiringCount: number;
    nudges: {
      id: string;
      tweetId: string;
      category: string;
      author: string;
      url: string;
      message: string;
      actionHint: string;
    }[];
  };
};

/** Loads all 4 pillars + Daily Jobs + Cold Outreach for the Morning Command Center on `/`. */
export async function loadMorningBriefing(): Promise<MorningBriefingData> {
  const now = new Date();
  const since36h = new Date(now.getTime() - 36 * 60 * 60 * 1000);

  const [
    settings,
    digests,
    githubAccountCount,
    gmailAccountCount,
    recentUsefulEmails,
    dueFollowUps,
    recentReplies,
    repliedCount,
    dailyJobs,
    openGoals,
    vault,
    unreadBookmarkCount,
    hiringBookmarkCount,
    fallbackBookmarks,
  ] = await Promise.all([
    loadSettings(),
    prisma.dailyDigest.findMany({ orderBy: { day: "desc" }, take: 12 }),
    prisma.gitHubAccount.count(),
    prisma.googleAccount.count(),
    prisma.emailMessage.findMany({
      where: {
        direction: EmailDirection.INCOMING,
        dismissedAt: null,
        sentAt: { gte: since36h },
        OR: [{ useful: true }, { useful: null }, { applicationId: { not: null } }, { coldEmailId: { not: null } }, { fromSpam: true }],
      },
      orderBy: { sentAt: "desc" },
      take: 8,
      include: { googleAccount: { select: { email: true } } },
    }),
    prisma.coldEmail.findMany({
      where: { status: ColdEmailStatus.SENT, followUpAt: { lte: now } },
      orderBy: { followUpAt: "asc" },
      take: 4,
      select: { id: true, toName: true, toEmail: true, company: true, subject: true, followUpAt: true },
    }),
    prisma.coldEmail.findMany({
      where: { status: ColdEmailStatus.REPLIED },
      orderBy: { repliedAt: "desc" },
      take: 3,
      select: { id: true, toName: true, toEmail: true, company: true, subject: true, repliedAt: true },
    }),
    prisma.coldEmail.count({ where: { status: ColdEmailStatus.REPLIED } }),
    prisma.agentCandidate.findMany({
      where: { status: { in: [AgentCandidateStatus.SCORED, AgentCandidateStatus.DRAFTED] } },
      orderBy: [{ score: "desc" }, { createdAt: "desc" }],
      take: 4,
      select: { id: true, title: true, company: true, score: true, url: true },
    }),
    prisma.learningGoal.findMany({
      orderBy: [{ done: "asc" }, { sort: "asc" }, { createdAt: "desc" }],
      take: 6,
      select: { id: true, title: true, topic: true, done: true },
    }),
    prisma.learningResource.findMany({
      orderBy: { createdAt: "asc" },
      take: 8,
      select: { id: true, name: true, url: true, domain: true, topic: true },
    }),
    prisma.xBookmark.count({ where: { status: BookmarkStatus.UNREAD } }),
    prisma.xBookmark.count({ where: { status: BookmarkStatus.UNREAD, category: "job" } }),
    prisma.xBookmark.findMany({
      where: { status: BookmarkStatus.UNREAD },
      orderBy: { bookmarkedAt: "desc" },
      take: 4,
    }),
  ]);

  const latestOf = (kind: DigestKind) => digests.find((d) => d.kind === kind) ?? null;

  const workDigest = latestOf(DigestKind.WORK);
  const workBullets = (workDigest?.bullets ?? {}) as {
    officeHighlights?: string[];
    personalHighlights?: string[];
    attentionItems?: string[];
  };
  const workMeta = (workDigest?.meta ?? {}) as {
    officeCommits?: number;
    personalCommits?: number;
    openPrs?: number;
    openIssues?: number;
  };

  const emailDigest = latestOf(DigestKind.EMAIL);
  const usefulEmails = recentUsefulEmails
    .filter((m) => m.useful !== false || m.applicationId !== null || m.coldEmailId !== null || m.fromSpam)
    .map((m) => ({
      id: m.id,
      from: m.fromName || m.fromAddress,
      subject: m.subject,
      summary: m.summary || m.subject,
      category: m.category ?? (m.applicationId ? "job_reply" : m.coldEmailId ? "cold_reply" : "important"),
      fromSpam: m.fromSpam,
      accountEmail: m.googleAccount?.email ?? null,
      applicationId: m.applicationId,
      sentAt: m.sentAt.toISOString(),
    }));

  const learningDigest = latestOf(DigestKind.LEARNING);
  const learningBullets = (learningDigest?.bullets ?? {}) as {
    studyHighlights?: string[];
    suggestedNextStep?: string;
  };

  const bookmarkDigest = latestOf(DigestKind.BOOKMARKS);
  const bookmarkBullets = (bookmarkDigest?.bullets ?? {}) as {
    nudges?: { id: string; tweetId: string; category: string; author: string; url: string; message: string; actionHint: string }[];
  };

  const nudges =
    bookmarkBullets.nudges && bookmarkBullets.nudges.length > 0
      ? bookmarkBullets.nudges
      : fallbackBookmarks.map((b) => ({
          id: b.id,
          tweetId: b.tweetId,
          category: b.category || "article",
          author: b.authorHandle || b.authorName,
          url: b.url,
          message: b.summary || b.text.slice(0, 120),
          actionHint: b.actionHint || "Review",
        }));

  return {
    lastNightlyRunAt: settings.nightlyLastRunAt,
    nightlyCronHour: settings.nightlyCronHour,
    nightlyProblem: settings.nightlyLastProblem,
    work: {
      accountCount: githubAccountCount,
      day: workDigest?.day ?? null,
      summary:
        workDigest?.summary ||
        (githubAccountCount === 0
          ? "Connect your personal and office GitHub accounts in Settings → GitHub to get nightly AI work summaries."
          : "No work summary generated yet. Click Sync briefing to run one now."),
      officeHighlights: workBullets.officeHighlights ?? [],
      personalHighlights: workBullets.personalHighlights ?? [],
      attentionItems: workBullets.attentionItems ?? [],
      officeCommits: workMeta.officeCommits ?? 0,
      personalCommits: workMeta.personalCommits ?? 0,
      openPrs: workMeta.openPrs ?? 0,
      openIssues: workMeta.openIssues ?? 0,
    },
    email: {
      gmailAccountCount,
      summary:
        emailDigest?.summary ||
        (gmailAccountCount === 0
          ? "Connect one or more Gmail accounts in Settings → Google for useful-only summaries & Spam rescue."
          : usefulEmails.length === 0
            ? "No useful new emails in the last 36 hours."
            : `${usefulEmails.length} useful emails across your inboxes.`),
      spamRescuedCount: usefulEmails.filter((m) => m.fromSpam).length,
      usefulEmails,
    },
    outreach: {
      repliedCount,
      dueFollowUps: dueFollowUps.map((c) => ({
        id: c.id,
        toName: c.toName,
        toEmail: c.toEmail,
        company: c.company,
        subject: c.subject,
        followUpAt: c.followUpAt!.toISOString(),
      })),
      recentReplies: recentReplies.map((c) => ({
        id: c.id,
        toName: c.toName,
        toEmail: c.toEmail,
        company: c.company,
        subject: c.subject,
        repliedAt: c.repliedAt?.toISOString() ?? null,
      })),
    },
    dailyJobs,
    learning: {
      summary:
        learningDigest?.summary ||
        "Add your favorite study sites to the Learning Vault and sync Chrome history to track what you read & watch.",
      studyHighlights: learningBullets.studyHighlights ?? [],
      suggestedNextStep: learningBullets.suggestedNextStep ?? "",
      openGoals,
      vault,
    },
    bookmarks: {
      summary:
        bookmarkDigest?.summary ||
        (unreadBookmarkCount === 0
          ? "Sync X bookmarks locally with Field Theory (`ft sync --no-media`) to get weekly AI nudges."
          : `${unreadBookmarkCount} unread X bookmarks waiting for review.`),
      unreadCount: unreadBookmarkCount,
      hiringCount: hiringBookmarkCount,
      nudges,
    },
  };
}
