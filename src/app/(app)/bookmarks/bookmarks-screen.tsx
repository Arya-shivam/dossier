"use client";

import { ArrowUpRight, Check, ChevronDown, ChevronUp, Clock, LayoutGrid, List, Mail, Sparkles, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition, type ReactNode } from "react";

import { ConnectXButton } from "@/components/connect-x-button";
import { PageContainer, PageHeader } from "@/components/page-header";
import { SyncRangePicker } from "@/components/sync-range-picker";
import { toastResult } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { BookmarkStatus } from "@/generated/prisma/enums";
import { cn } from "@/lib/cn";
import {
  deleteBookmarkAction,
  syncBookmarksAction,
  updateBookmarkStatusAction,
} from "@/lib/daily-briefing/actions";
import {
  extractEmailsFromText,
  inferCompanyFromLead,
  inferRecipientName,
  inferRoleFromText,
} from "@/lib/outreach/bookmark-leads";
import type { SyncRangeInput } from "@/lib/sync-range";

type BookmarkNudge = {
  id: string;
  tweetId: string;
  category: string;
  author: string;
  url: string;
  message: string;
  actionHint: string;
};

type BookmarkDigestView = {
  day: string;
  summary: string;
  nudges: BookmarkNudge[];
  cliRan?: boolean;
  cliWarning?: string | null;
};

type BookmarkView = {
  id: string;
  tweetId: string;
  authorHandle: string;
  authorName: string;
  url: string;
  text: string;
  category: string;
  summary: string;
  actionHint: string;
  status: BookmarkStatus;
  bookmarkedAt: string;
  snoozedUntil: string | null;
};

type FilterTab = "unread" | "job" | "repo" | "learn" | "snoozed" | "done";
type ViewMode = "grid" | "list";

const CATEGORY_META: Record<string, { label: string; dotClass: string }> = {
  job: { label: "Hiring / Job", dotClass: "bg-fresh" },
  repo: { label: "Repo", dotClass: "bg-office" },
  tool: { label: "Tool", dotClass: "bg-office" },
  article: { label: "Article", dotClass: "bg-personal" },
  tutorial: { label: "Tutorial", dotClass: "bg-personal" },
  idea: { label: "Idea", dotClass: "bg-warning" },
  other: { label: "Other", dotClass: "bg-muted" },
};

function categoryStyle(category: string) {
  return CATEGORY_META[category] ?? { label: category, dotClass: "bg-muted" };
}

function relativeDate(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diffHours = Math.floor((Date.now() - ts) / 3_600_000);
  if (diffHours < 1) return "Just now";
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return `${diffDays}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Pulls a crisp 1-line headline when a bookmark has no AI summary yet. */
function fallbackHeadline(text: string): string {
  const firstLine = text
    .replace(/https?:\/\/\S+/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) return text.slice(0, 120);
  return firstLine.length > 120 ? `${firstLine.slice(0, 117).trimEnd()}…` : firstLine;
}

export function BookmarksScreen({
  digest,
  bookmarks,
  jevConfigured,
  xConnected,
  desktopXConnectAvailable,
  overview,
}: {
  overview?: ReactNode;
  digest: BookmarkDigestView | null;
  bookmarks: BookmarkView[];
  jevConfigured: boolean;
  xConnected: boolean;
  desktopXConnectAvailable: boolean;
}) {
  const router = useRouter();
  const [busy, startBusy] = useTransition();
  const [syncRange, setSyncRange] = useState<SyncRangeInput>({ preset: "14d" });
  const [tab, setTab] = useState<FilterTab>("unread");
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [nudgesOpen, setNudgesOpen] = useState(false);
  const [expandedPosts, setExpandedPosts] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState("");

  const syncNow = (runCli: boolean, reclassify = false) =>
    startBusy(async () => {
      toastResult(await syncBookmarksAction({ runCli, reclassify, range: syncRange }));
      router.refresh();
    });

  const setStatus = (id: string, status: BookmarkStatus, snoozeDays?: number) =>
    startBusy(async () => {
      if (toastResult(await updateBookmarkStatusAction({ id, status, snoozeDays })).ok) router.refresh();
    });

  const remove = (id: string) =>
    startBusy(async () => {
      if (toastResult(await deleteBookmarkAction({ id })).ok) router.refresh();
    });

  const counts = useMemo(
    () => ({
      unread: bookmarks.filter((b) => b.status === BookmarkStatus.UNREAD).length,
      job: bookmarks.filter((b) => b.status === BookmarkStatus.UNREAD && b.category === "job").length,
      repo: bookmarks.filter((b) => b.status === BookmarkStatus.UNREAD && (b.category === "repo" || b.category === "tool")).length,
      learn: bookmarks.filter((b) => b.status === BookmarkStatus.UNREAD && (b.category === "article" || b.category === "tutorial")).length,
      snoozed: bookmarks.filter((b) => b.status === BookmarkStatus.SNOOZED).length,
      done: bookmarks.filter((b) => b.status === BookmarkStatus.DONE).length,
    }),
    [bookmarks],
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return bookmarks.filter((b) => {
      if (tab === "unread" && b.status !== BookmarkStatus.UNREAD) return false;
      if (tab === "job" && !(b.status === BookmarkStatus.UNREAD && b.category === "job")) return false;
      if (tab === "repo" && !(b.status === BookmarkStatus.UNREAD && (b.category === "repo" || b.category === "tool"))) return false;
      if (tab === "learn" && !(b.status === BookmarkStatus.UNREAD && (b.category === "article" || b.category === "tutorial"))) return false;
      if (tab === "snoozed" && b.status !== BookmarkStatus.SNOOZED) return false;
      if (tab === "done" && b.status !== BookmarkStatus.DONE) return false;
      if (!q) return true;
      return (
        b.text.toLowerCase().includes(q) ||
        b.summary.toLowerCase().includes(q) ||
        b.authorHandle.toLowerCase().includes(q) ||
        b.authorName.toLowerCase().includes(q) ||
        b.category.toLowerCase().includes(q)
      );
    });
  }, [bookmarks, tab, query]);

  const tabs: { id: FilterTab; label: string; count: number }[] = [
    { id: "unread", label: "Unread", count: counts.unread },
    { id: "job", label: "Hiring / Jobs", count: counts.job },
    { id: "repo", label: "Repos & Tools", count: counts.repo },
    { id: "learn", label: "Articles & Tutorials", count: counts.learn },
    { id: "snoozed", label: "Snoozed", count: counts.snoozed },
    { id: "done", label: "Done", count: counts.done },
  ];

  const togglePost = (id: string) =>
    setExpandedPosts((prev) => ({ ...prev, [id]: !prev[id] }));

  return (
    <PageHeader
      title="Bookmarks"
      description={`${counts.unread} unread · ${counts.job} hiring · ${counts.repo} repos and tools · ${counts.learn} articles`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <SyncRangePicker
            value={syncRange}
            onChange={setSyncRange}
            disabled={busy}
            ariaLabel="Bookmarks sync range"
          />
          {desktopXConnectAvailable && !xConnected && (
            <ConnectXButton connected={false} variant="primary" />
          )}
          {bookmarks.length > 0 && (
            <Button variant="secondary" onClick={() => syncNow(false, true)} disabled={busy}>
              {jevConfigured ? "Re-classify with Jev" : "Re-classify"}
            </Button>
          )}
          <Button variant="secondary" onClick={() => syncNow(false)} disabled={busy}>
            Re-import file
          </Button>
          <Button
            variant={desktopXConnectAvailable && !xConnected ? "secondary" : "primary"}
            onClick={() => syncNow(true)}
            disabled={busy}
          >
            {busy ? "Syncing…" : "Sync Field Theory now"}
          </Button>
        </div>
      }
    >
      {overview}

      <PageContainer>
        {/* Compact flat AI Nudges strip */}
        <section aria-label="AI Bookmark Nudges" className="rounded-card border border-line-card bg-card px-5 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-[1_1_260px]">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink">
                  <Sparkles size={13} className="text-muted" aria-hidden="true" />
                  AI Bookmark Nudges
                </span>
                <span className="text-meta text-muted">
                  {digest ? `Updated ${digest.day}` : "Sync Field Theory to populate"}
                </span>
                {digest && digest.nudges.length > 0 && (
                  <span className="text-meta font-medium text-ink tabular-nums">
                    · {digest.nudges.length} highlights
                  </span>
                )}
              </div>
              <p className="mt-1 text-sm leading-snug text-muted">
                {digest?.summary ??
                  "Field Theory CLI is bundled in Almanac Desktop and syncs your X bookmarks automatically once a day. Click Connect X once to enable background sync even while Chrome is open."}
              </p>
              {digest && (digest.cliWarning || digest.cliRan === false) && (
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-3 rounded-control border border-warning/40 bg-warning/10 px-3 py-2 text-xs leading-relaxed text-ink">
                  <p className="min-w-0 flex-1">
                    <span className="font-semibold">Live X fetch didn&apos;t run:</span>{" "}
                    {digest.cliWarning ??
                      "Showing bookmarks from your local Field Theory cache. Connect X once so Almanac can sync automatically in the background."}
                  </p>
                  {desktopXConnectAvailable ? (
                    <ConnectXButton connected={xConnected} size="sm" variant="primary" />
                  ) : (
                    <Link href="/settings?section=github" className="shrink-0 font-medium underline underline-offset-2">
                      Configure X cookies →
                    </Link>
                  )}
                </div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-4 text-meta">
              <Link href="/settings?section=github" className="font-medium text-muted hover:text-ink">
                JSONL path
              </Link>
              {digest && digest.nudges.length > 0 && (
                <button
                  type="button"
                  onClick={() => setNudgesOpen((v) => !v)}
                  className="inline-flex items-center gap-1 font-medium text-ink hover:underline underline-offset-2"
                >
                  {nudgesOpen ? "Hide nudges" : `Show ${digest.nudges.length} nudges`}
                  {nudgesOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </button>
              )}
            </div>
          </div>

          {nudgesOpen && digest && digest.nudges.length > 0 && (
            <ul className="mt-3.5 grid grid-cols-1 gap-x-6 divide-y divide-line border-t border-line pt-2 md:grid-cols-2 md:divide-y-0">
              {digest.nudges.map((nudge) => {
                const cat = categoryStyle(nudge.category);
                return (
                  <li key={nudge.id} className="flex flex-col justify-between gap-2 border-b border-line py-3 last:border-b-0">
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                          <span className={cn("size-1.5 rounded-full", cat.dotClass)} aria-hidden="true" />
                          {cat.label}
                        </span>
                        {nudge.author && <span className="truncate text-muted">{nudge.author}</span>}
                      </div>
                      <p className="text-sm font-medium leading-snug text-ink">{nudge.message}</p>
                      {nudge.actionHint && <p className="text-meta text-muted">Next: {nudge.actionHint}</p>}
                    </div>
                    <div className="flex items-center gap-4 pt-0.5 text-xs">
                      <a href={nudge.url} target="_blank" rel="noreferrer" className="font-medium text-ink hover:underline underline-offset-2">
                        Open ↗
                      </a>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setStatus(nudge.id, BookmarkStatus.DONE)}
                        className="font-medium text-muted hover:text-ink disabled:opacity-50"
                      >
                        Mark done
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Flat underline tabs + Search + View toggle */}
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-line">
          <div className="-mb-px flex flex-wrap items-center gap-5">
            {tabs.map((t) => {
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={cn(
                    "relative flex cursor-pointer items-center gap-1.5 border-b-2 pb-3 text-sm font-medium motion-safe:transition-[color,border-color] motion-safe:duration-200",
                    active
                      ? "border-ink text-ink"
                      : "border-transparent text-muted hover:text-ink",
                  )}
                >
                  <span>{t.label}</span>
                  <span className={cn("text-xs font-medium tabular-nums motion-safe:transition-colors motion-safe:duration-200", active ? "text-ink" : "text-muted")}>
                    {t.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex w-full flex-wrap items-center gap-2 pb-2.5 sm:w-auto">
            <Input
              aria-label="Search bookmarks"
              placeholder="Search topic, author, takeaway…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="min-w-0 flex-1 sm:w-[250px]"
            />
            <div className="inline-flex rounded-control border border-line-field bg-card p-0.5" role="group" aria-label="Layout view">
              <button
                type="button"
                aria-label="Grid view"
                aria-pressed={viewMode === "grid"}
                onClick={() => setViewMode("grid")}
                className={cn(
                  "rounded-[4px] p-1.5 transition-colors",
                  viewMode === "grid" ? "bg-selected text-ink" : "text-muted hover:text-ink",
                )}
              >
                <LayoutGrid size={14} />
              </button>
              <button
                type="button"
                aria-label="List view"
                aria-pressed={viewMode === "list"}
                onClick={() => setViewMode("list")}
                className={cn(
                  "rounded-[4px] p-1.5 transition-colors",
                  viewMode === "list" ? "bg-selected text-ink" : "text-muted hover:text-ink",
                )}
              >
                <List size={14} />
              </button>
            </div>
          </div>
        </div>

        {/* Bookmark Grid / List */}
        {visible.length === 0 ? (
          <Card className="flex flex-col items-start gap-2">
            <h3 className="text-card text-ink">No bookmarks in this view</h3>
            <p className="text-sm text-muted">
              {bookmarks.length === 0
                ? "Nothing imported yet. Once Field Theory exports ~/.fieldtheory/bookmarks/bookmarks.jsonl, click Sync Field Theory now."
                : "Try another filter tab or clear the search query."}
            </p>
          </Card>
        ) : (
          <div className={cn(viewMode === "grid" ? "grid grid-cols-1 gap-4 md:grid-cols-2" : "flex flex-col divide-y divide-line rounded-card border border-line-card bg-card")}>
            {visible.map((b) => {
              const cat = categoryStyle(b.category);
              const headline = b.summary.trim() || fallbackHeadline(b.text);
              const isExpanded = Boolean(expandedPosts[b.id]);
              const isLong = b.text.trim().length > 150;
              const emails = extractEmailsFromText(b.text);
              const primaryEmail = emails[0] ?? "";
              const outreachParams = new URLSearchParams();
              if (primaryEmail) outreachParams.set("to", primaryEmail);
              const inferredName = inferRecipientName(b.authorName, b.authorHandle);
              if (inferredName) outreachParams.set("name", inferredName);
              const inferredCompany = inferCompanyFromLead({ email: primaryEmail, text: b.text });
              if (inferredCompany) outreachParams.set("company", inferredCompany);
              const inferredRole = inferRoleFromText(b.text);
              if (inferredRole) outreachParams.set("role", inferredRole);
              outreachParams.set(
                "context",
                `From X bookmark by ${b.authorHandle || b.authorName} (${b.url}): ${b.summary || b.text.slice(0, 280)}`,
              );
              const outreachHref = `/outreach?${outreachParams.toString()}`;

              return (
                <article
                  key={b.id}
                  className={cn(
                    "flex flex-col justify-between gap-3 transition-colors",
                    viewMode === "grid"
                      ? "rounded-card border border-line-card bg-card p-5 hover:border-line-strong"
                      : "px-5 py-4 hover:bg-hover/40",
                  )}
                >
                  <div className="flex flex-col gap-2">
                    {/* Flat meta row: 6px dot + category + author + relative date */}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                          <span className={cn("size-1.5 rounded-full", cat.dotClass)} aria-hidden="true" />
                          {cat.label}
                        </span>
                        <span className="text-faint" aria-hidden="true">·</span>
                        <span className="truncate font-medium text-ink">
                          {b.authorName || b.authorHandle || "X post"}
                        </span>
                        {b.authorHandle && b.authorHandle !== b.authorName && (
                          <span className="truncate text-muted">{b.authorHandle}</span>
                        )}
                      </div>
                      <span className="shrink-0 text-muted tabular-nums">
                        {relativeDate(b.bookmarkedAt)}
                      </span>
                    </div>

                    {/* Clear scannable takeaway headline */}
                    <h3 className="text-field leading-snug font-semibold text-ink text-pretty">
                      {headline}
                    </h3>

                    {/* Original post snippet with clean expand/collapse */}
                    {b.text.trim() && b.text.trim() !== headline && (
                      <div className="flex flex-col gap-1">
                        <p
                          className={cn(
                            "whitespace-pre-wrap break-words text-control leading-relaxed text-muted",
                            !isExpanded && "line-clamp-2",
                          )}
                        >
                          {b.text}
                        </p>
                        {isLong && (
                          <button
                            type="button"
                            onClick={() => togglePost(b.id)}
                            className="self-start text-meta font-medium text-muted hover:text-ink"
                          >
                            {isExpanded ? "Show less" : "Show full post"}
                          </button>
                        )}
                      </div>
                    )}

                    {/* Flat inline action cue */}
                    {b.actionHint && (
                      <p className="text-meta leading-snug text-muted">
                        <span className="font-medium text-ink">Next: </span>
                        {b.actionHint}
                      </p>
                    )}
                  </div>

                  {/* Flat inline text action footer */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-4">
                      <a
                        href={b.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-semibold text-ink hover:underline underline-offset-2"
                      >
                        Open on X <ArrowUpRight size={12} />
                      </a>
                      {b.status !== BookmarkStatus.DONE ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setStatus(b.id, BookmarkStatus.DONE)}
                          className="inline-flex items-center gap-1 font-medium text-muted hover:text-ink disabled:opacity-50"
                        >
                          <Check size={12} /> Done
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setStatus(b.id, BookmarkStatus.UNREAD)}
                          className="font-medium text-muted hover:text-ink disabled:opacity-50"
                        >
                          Reopen
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3.5 text-muted">
                      {b.status === BookmarkStatus.UNREAD && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setStatus(b.id, BookmarkStatus.SNOOZED, 3)}
                          className="inline-flex items-center gap-1 font-medium hover:text-ink disabled:opacity-50"
                        >
                          <Clock size={12} /> 3d
                        </button>
                      )}
                      <Link
                        href={outreachHref}
                        className={cn(
                          "inline-flex items-center gap-1 font-medium hover:text-ink",
                          primaryEmail && "font-semibold text-ink",
                        )}
                        title={primaryEmail ? `Send email to ${primaryEmail}` : "Draft cold email"}
                      >
                        <Mail size={12} /> {primaryEmail ? "Send email" : "Email"}
                      </Link>
                      {b.category === "job" && !primaryEmail && (
                        <Link href="/new?fresh=1" className="font-semibold text-ink hover:underline underline-offset-2">
                          Apply →
                        </Link>
                      )}
                      <button
                        type="button"
                        aria-label="Delete bookmark"
                        title="Delete bookmark"
                        disabled={busy}
                        onClick={() => remove(b.id)}
                        className="p-0.5 text-muted hover:text-error disabled:opacity-50"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </PageContainer>
    </PageHeader>
  );
}
