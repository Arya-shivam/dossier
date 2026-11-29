import type { Metadata } from "next";

import { DigestKind } from "@/generated/prisma/enums";
import { isJevConfigured } from "@/lib/ai/jev";
import { prisma } from "@/lib/prisma";

import { BookmarksScreen } from "./bookmarks-screen";

export const metadata: Metadata = { title: "X Bookmarks" };

export default async function BookmarksPage() {
  const [digestRow, bookmarks, jevConfigured] = await Promise.all([
    prisma.dailyDigest.findFirst({ where: { kind: DigestKind.BOOKMARKS }, orderBy: { day: "desc" } }),
    prisma.xBookmark.findMany({
      orderBy: [{ bookmarkedAt: "desc" }, { createdAt: "desc" }],
      take: 150,
    }),
    isJevConfigured(),
  ]);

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

  const digest = digestRow
    ? {
        day: digestRow.day,
        summary: digestRow.summary,
        nudges: bullets.nudges ?? [],
      }
    : null;

  return (
    <BookmarksScreen
      digest={digest}
      jevConfigured={jevConfigured}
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
