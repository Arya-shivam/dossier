import type { Metadata } from "next";
import { Suspense } from "react";

import { DigestKind } from "@/generated/prisma/enums";
import { isJevConfigured } from "@/lib/ai/jev";
import { hasDesktopXAuthBridge } from "@/lib/desktop-x-auth";
import { prisma } from "@/lib/prisma";
import { secretState, X_COOKIE_AUTH_TOKEN, X_COOKIE_CT0 } from "@/lib/secrets";
import { loadSettings } from "@/lib/settings-data";

import { BookmarksScreen } from "./bookmarks-screen";
import { BookmarksOverview, OverviewSkeleton } from "../overviews";

export const metadata: Metadata = { title: "X Bookmarks" };

export default async function BookmarksPage() {
  const [digestRow, bookmarks, jevConfigured, settings] = await Promise.all([
    prisma.dailyDigest.findFirst({ where: { kind: DigestKind.BOOKMARKS }, orderBy: { day: "desc" } }),
    prisma.xBookmark.findMany({
      orderBy: [{ bookmarkedAt: "desc" }, { createdAt: "desc" }],
      take: 150,
    }),
    isJevConfigured(),
    loadSettings(),
  ]);

  const xConnected =
    secretState(X_COOKIE_CT0, settings.xCookieCt0Enc) === "set" &&
    secretState(X_COOKIE_AUTH_TOKEN, settings.xCookieAuthTokenEnc) === "set";
  const desktopXConnectAvailable = hasDesktopXAuthBridge();

  const bullets = (digestRow?.bullets ?? {}) as {
    nudges?: {
      id: string;
      tweetId: string;
      category: string;
      author: string;
      url: string;
      message: string;
      actionHint: string;
    }[];
  };

  const meta = (digestRow?.meta ?? {}) as {
    cliRan?: boolean;
    cliWarning?: string | null;
    error?: string | null;
  };

  const digest = digestRow
    ? {
        day: digestRow.day,
        summary: digestRow.summary,
        nudges: bullets.nudges ?? [],
        cliRan: meta.cliRan ?? true,
        cliWarning: meta.cliWarning ?? meta.error ?? null,
      }
    : null;

  return (
    <BookmarksScreen
      overview={
        <Suspense fallback={<OverviewSkeleton wide />}>
          <BookmarksOverview />
        </Suspense>
      }
      digest={digest}
      jevConfigured={jevConfigured}
      xConnected={xConnected}
      desktopXConnectAvailable={desktopXConnectAvailable}
      bookmarks={bookmarks.map((b) => ({
        id: b.id,
        tweetId: b.tweetId,
        authorHandle: b.authorHandle,
        authorName: b.authorName,
        url: b.url,
        text: b.text,
        category: b.category,
        summary: b.summary,
        actionHint: b.actionHint,
        status: b.status,
        bookmarkedAt: (b.bookmarkedAt ?? b.createdAt).toISOString(),
        snoozedUntil: b.snoozedUntil?.toISOString() ?? null,
      }))}
    />
  );
}
