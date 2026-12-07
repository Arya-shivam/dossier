import type { Metadata } from "next";
import { Suspense } from "react";

import { isAiConfigured } from "@/lib/ai/config";
import { loadGoogleAccounts } from "@/lib/google/account";
import { hasScopes } from "@/lib/google/oauth";
import { extractBookmarkHiringLeads } from "@/lib/outreach/bookmark-leads";
import { prisma } from "@/lib/prisma";

import { OutreachScreen } from "./outreach-screen";
import { OutreachOverview, OverviewSkeleton } from "../overviews";

export const metadata: Metadata = { title: "Cold email" };

export default async function OutreachPage({ searchParams }: PageProps<"/outreach">) {
  const [params, records, bookmarks, accounts, aiReady] = await Promise.all([
    searchParams,
    prisma.coldEmail.findMany({
      orderBy: [{ status: "asc" }, { updatedAt: "desc" }],
      include: {
        googleAccount: { select: { id: true, email: true } },
        emails: {
          orderBy: { sentAt: "desc" },
          take: 3,
          select: { id: true, direction: true, fromName: true, fromAddress: true, summary: true, subject: true, sentAt: true, fromSpam: true },
        },
      },
    }),
    prisma.xBookmark.findMany({
      orderBy: [{ bookmarkedAt: "desc" }, { createdAt: "desc" }],
      take: 400,
      select: {
        id: true,
        tweetId: true,
        authorHandle: true,
        authorName: true,
        url: true,
        text: true,
        category: true,
        summary: true,
        actionHint: true,
        status: true,
        bookmarkedAt: true,
      },
    }),
    loadGoogleAccounts(),
    isAiConfigured(),
  ]);

  const sendableAccounts = accounts
    .filter((a) => hasScopes(a.scopes, "send"))
    .map((a) => ({ id: a.id, email: a.email, isPrimary: a.isPrimary }));

  const hiringLeads = extractBookmarkHiringLeads(bookmarks, records);

  return (
    <OutreachScreen
      overview={
        <Suspense fallback={<OverviewSkeleton wide />}>
          <OutreachOverview />
        </Suspense>
      }
      leads={hiringLeads}
      records={records.map((r) => ({
        id: r.id,
        googleAccountId: r.googleAccountId,
        senderEmail: r.googleAccount?.email ?? null,
        toName: r.toName,
        toEmail: r.toEmail,
        company: r.company,
        role: r.role,
        subject: r.subject,
        body: r.body,
        status: r.status,
        sentAt: r.sentAt?.toISOString() ?? null,
        repliedAt: r.repliedAt?.toISOString() ?? null,
        followUpAt: r.followUpAt?.toISOString() ?? null,
        notes: r.notes,
        replies: r.emails
          .filter((m) => m.direction === "INCOMING")
          .map((m) => ({
            id: m.id,
            from: m.fromName || m.fromAddress,
            summary: m.summary || m.subject,
            sentAt: m.sentAt.toISOString(),
            fromSpam: m.fromSpam,
          })),
      }))}
      accounts={sendableAccounts}
      aiReady={aiReady}
      prefill={{
        toEmail: typeof params.to === "string" ? params.to : "",
        toName: typeof params.name === "string" ? params.name : "",
        company: typeof params.company === "string" ? params.company : "",
        role: typeof params.role === "string" ? params.role : "",
        context: typeof params.context === "string" ? params.context : "",
      }}
    />
  );
}
