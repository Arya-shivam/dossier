"use client";

import { ArrowUpRight, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { PAGE_CONTAINER_CLASS } from "@/components/page-header";
import { toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { BookmarkStatus } from "@/generated/prisma/enums";
import { cn } from "@/lib/cn";
import {
  runNightlyBriefingAction,
  toggleLearningGoalAction,
  updateBookmarkStatusAction,
} from "@/lib/daily-briefing/actions";
import type { MorningBriefingData } from "@/lib/daily-briefing/data";
import { checkInbox } from "@/lib/google/actions";

const flatCard = "flex flex-col gap-3.5 rounded-panel border border-line-card bg-card p-5";

function formatCronHour(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  if (h === 0) return "12:00 AM";
  if (h === 12) return "12:00 PM";
  return h < 12 ? `${h}:00 AM` : `${h - 12}:00 PM`;
}

export function MorningBriefing({ data }: { data: MorningBriefingData }) {
  const router = useRouter();
  const [syncingBriefing, startBriefing] = useTransition();
  const [syncingInbox, startInbox] = useTransition();
  const [mutating, startMutating] = useTransition();

  const onSyncBriefing = () =>
    startBriefing(async () => {
      toastResult(await runNightlyBriefingAction({}));
      router.refresh();
    });

  const onSyncInbox = () =>
    startInbox(async () => {
      toastResult(await checkInbox({}));
      router.refresh();
    });

  const onToggleGoal = (id: string, done: boolean) =>
    startMutating(async () => {
      if (toastResult(await toggleLearningGoalAction({ id, done })).ok) router.refresh();
    });

  const onDoneBookmark = (id: string) =>
    startMutating(async () => {
      if (toastResult(await updateBookmarkStatusAction({ id, status: BookmarkStatus.DONE })).ok) router.refresh();
    });

  const lastRunLabel = data.lastNightlyRunAt
    ? new Date(data.lastNightlyRunAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : "Not synced yet";

  return (
    <section aria-label="Morning Command Center" className={cn(PAGE_CONTAINER_CLASS, "flex flex-col gap-6 pb-16")}>
      {/* Quiet top bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h2 className="text-section text-ink">Morning Briefing</h2>
          <p className="text-meta text-muted">
            Nightly {formatCronHour(data.nightlyCronHour)} · Last sync <span className="font-medium text-ink">{lastRunLabel}</span>
            {data.nightlyProblem ? <span className="text-warning"> · {data.nightlyProblem}</span> : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={onSyncInbox} disabled={syncingInbox}>
            <RefreshCw size={13} className={cn("mr-1.5", syncingInbox && "animate-spin")} />
            {syncingInbox ? "Checking Gmail…" : "Sync Inbox"}
          </Button>
          <Button size="sm" variant="secondary" onClick={onSyncBriefing} disabled={syncingBriefing}>
            <RefreshCw size={13} className={cn("mr-1.5", syncingBriefing && "animate-spin")} />
            {syncingBriefing ? "Running briefing…" : "Sync Briefing"}
          </Button>
        </div>
      </div>

      {/* Unified flat KPI strip (one surface, subtle hairlines, zero box clutter) */}
      <div className="grid grid-cols-2 divide-y divide-line overflow-hidden rounded-panel border border-line-card bg-card sm:grid-cols-3 lg:grid-cols-5 lg:divide-x lg:divide-y-0">
        <MetricCell
          href="/work?area=office"
          label="Office / HK"
          value={String(data.work.officeCommits)}
          detail={data.work.openPrs > 0 ? `${data.work.openPrs} open PR${data.work.openPrs === 1 ? "" : "s"}` : "commits (7d)"}
          dotClass="bg-office"
        />
        <MetricCell
          href="/work?area=personal"
          label="Personal"
          value={String(data.work.personalCommits)}
          detail={data.work.openIssues > 0 ? `${data.work.openIssues} open issue${data.work.openIssues === 1 ? "" : "s"}` : "commits (7d)"}
          dotClass="bg-personal"
        />
        <MetricCell
          href="/inbox"
          label="Useful Inbox"
          value={String(data.email.usefulEmails.length)}
          detail={data.email.spamRescuedCount > 0 ? `${data.email.spamRescuedCount} rescued from spam` : "priority threads"}
          dotClass="bg-ink/35"
        />
        <MetricCell
          href="/learning"
          label="Learning"
          value={String(data.learning.openGoals.length)}
          detail={`${data.learning.vault.length} vault ${data.learning.vault.length === 1 ? "site" : "sites"}`}
          dotClass="bg-ink/35"
        />
        <MetricCell
          href="/bookmarks"
          label="X Bookmarks"
          value={String(data.bookmarks.unreadCount)}
          detail={data.bookmarks.hiringCount > 0 ? `${data.bookmarks.hiringCount} hiring leads` : "unread saved"}
          dotClass="bg-ink/35"
        />
      </div>

      {/* Work & Projects: strictly segregated Office / HK vs Personal Projects in one flat split panel */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-2.5">
            <h3 className="text-card text-ink">Work &amp; Projects</h3>
            {data.work.accountCount > 0 && (
              <span className="text-meta text-muted">
                {data.work.accountCount} GitHub {data.work.accountCount === 1 ? "account" : "accounts"}
              </span>
            )}
          </div>
          <Link href="/work" className="inline-flex items-center gap-1 text-meta font-medium text-muted hover:text-ink">
            All repos <ArrowUpRight size={13} />
          </Link>
        </div>

        {data.work.accountCount === 0 ? (
          <div className={cn(flatCard, "items-start")}>
            <p className="text-sm text-muted">{data.work.summary}</p>
            <Link href="/settings?section=github" className={buttonClassName("secondary", "sm")}>
              Connect GitHub accounts
            </Link>
          </div>
        ) : (
          <div className="grid grid-cols-1 divide-y divide-line overflow-hidden rounded-panel border border-line-card bg-card lg:grid-cols-2 lg:divide-x lg:divide-y-0">
            {/* Office / HK column */}
            <article className="flex flex-col gap-3.5 p-5">
              <div className="flex items-baseline justify-between gap-3">
                <div className="flex items-center gap-2">
                  <span className="size-2 shrink-0 rounded-full bg-office" />
                  <h4 className="text-field font-semibold text-ink">Office / Internship (HK)</h4>
                </div>
                <div className="flex items-center gap-3 text-meta text-muted">
                  <span className="tabular-nums">
                    <strong className="font-semibold text-ink">{data.work.officeCommits}</strong> commits ·{" "}
                    <strong className="font-semibold text-ink">{data.work.openPrs}</strong> PRs
                  </span>
                  <Link href="/work?area=office" className="font-medium hover:text-ink">
                    Open →
                  </Link>
                </div>
              </div>

              {data.work.officeHighlights.length === 0 ? (
                <p className="border-t border-line pt-3 text-sm text-muted">No Office commits or PR highlights recorded yet.</p>
              ) : (
                <ul className="flex flex-col gap-2 border-t border-line pt-3">
                  {data.work.officeHighlights.slice(0, 4).map((item, i) => (
                    <li key={i} className="flex items-start gap-2.5 text-sm leading-snug text-ink">
                      <span className="mt-2 size-1 shrink-0 rounded-full bg-muted" />
                      <span className="min-w-0 flex-1">{item}</span>
                    </li>
                  ))}
                </ul>
              )}
            </article>

            {/* Personal column */}
            <article className="flex flex-col gap-3.5 p-5">
              <div className="flex items-baseline justify-between gap-3">
                <div className="flex items-center gap-2">
                  <span className="size-2 shrink-0 rounded-full bg-personal" />
                  <h4 className="text-field font-semibold text-ink">Personal Projects</h4>
                </div>
                <div className="flex items-center gap-3 text-meta text-muted">
                  <span className="tabular-nums">
                    <strong className="font-semibold text-ink">{data.work.personalCommits}</strong> commits ·{" "}
                    <strong className="font-semibold text-ink">{data.work.openIssues}</strong> issues
                  </span>
                  <Link href="/work?area=personal" className="font-medium hover:text-ink">
                    Open →
                  </Link>
                </div>
              </div>

              {data.work.personalHighlights.length === 0 ? (
                <p className="border-t border-line pt-3 text-sm text-muted">No Personal project highlights recorded yet.</p>
              ) : (
                <ul className="flex flex-col gap-2 border-t border-line pt-3">
                  {data.work.personalHighlights.slice(0, 4).map((item, i) => (
                    <li key={i} className="flex items-start gap-2.5 text-sm leading-snug text-ink">
                      <span className="mt-2 size-1 shrink-0 rounded-full bg-muted" />
                      <span className="min-w-0 flex-1">{item}</span>
                    </li>
                  ))}
                </ul>
              )}
            </article>
          </div>
        )}
      </div>

      {/* Lower Daily Hub: Inbox & Outreach · Learning & Vault · X Bookmarks */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {/* 1. Useful Inbox & Outreach */}
        <article className={flatCard}>
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-card text-ink">Inbox &amp; Outreach</h3>
            <div className="flex items-center gap-3 text-meta font-medium text-muted">
              <Link href="/inbox" className="hover:text-ink">
                Inbox
              </Link>
              <Link href="/outreach" className="hover:text-ink">
                Outreach →
              </Link>
            </div>
          </div>

          {data.email.spamRescuedCount > 0 && (
            <p className="text-meta font-medium text-warning">
              {data.email.spamRescuedCount} important email{data.email.spamRescuedCount === 1 ? "" : "s"} rescued from Spam
            </p>
          )}

          <p className="text-sm leading-relaxed text-muted">{data.email.summary}</p>

          {data.email.usefulEmails.length > 0 && (
            <ul className="divide-y divide-line border-t border-line">
              {data.email.usefulEmails.slice(0, 4).map((m) => (
                <li key={m.id} className="py-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={m.applicationId ? `/applications/${m.applicationId}?tab=conversation` : "/inbox"}
                      className="truncate text-sm font-semibold text-ink hover:underline"
                    >
                      {m.from}
                    </Link>
                    {m.fromSpam && <span className="text-[11px] font-semibold text-warning">Spam rescue</span>}
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-meta text-muted">{m.summary}</p>
                </li>
              ))}
            </ul>
          )}

          {(data.outreach.dueFollowUps.length > 0 || data.outreach.recentReplies.length > 0 || data.dailyJobs.length > 0) && (
            <div className="mt-auto flex flex-wrap gap-x-4 gap-y-1.5 border-t border-line pt-3 text-meta font-medium">
              {data.outreach.recentReplies.length > 0 && (
                <Link href="/outreach" className="text-ink hover:underline">
                  {data.outreach.repliedCount} cold email {data.outreach.repliedCount === 1 ? "reply" : "replies"}
                </Link>
              )}
              {data.outreach.dueFollowUps.length > 0 && (
                <Link href="/outreach" className="text-warning hover:underline">
                  {data.outreach.dueFollowUps.length} follow-up{data.outreach.dueFollowUps.length === 1 ? "" : "s"} due
                </Link>
              )}
              {data.dailyJobs.length > 0 && (
                <Link href="/agent" className="text-ink hover:underline">
                  {data.dailyJobs.length} daily job picks
                </Link>
              )}
            </div>
          )}

          {data.email.gmailAccountCount === 0 && (
            <div className="mt-auto pt-2">
              <Link href="/settings?section=google" className={buttonClassName("secondary", "sm")}>
                Connect Gmail accounts
              </Link>
            </div>
          )}
        </article>

        {/* 2. Learning & Vault */}
        <article className={flatCard}>
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-card text-ink">Learning &amp; Vault</h3>
            <Link href="/learning" className="text-meta font-medium text-muted hover:text-ink">
              Open →
            </Link>
          </div>

          <p className="text-sm leading-relaxed text-muted">{data.learning.summary}</p>

          {data.learning.suggestedNextStep && (
            <p className="border-t border-line pt-3 text-meta">
              <span className="font-semibold text-ink">Next: </span>
              <span className="text-muted">{data.learning.suggestedNextStep}</span>
            </p>
          )}

          {data.learning.openGoals.length > 0 && (
            <ul className="flex flex-col gap-2 border-t border-line pt-3">
              {data.learning.openGoals.slice(0, 4).map((g) => (
                <li key={g.id} className="flex items-center gap-2.5 text-sm">
                  <input
                    type="checkbox"
                    checked={g.done}
                    disabled={mutating}
                    onChange={() => onToggleGoal(g.id, !g.done)}
                    className="size-3.5 cursor-pointer rounded accent-ink"
                  />
                  <span className={cn("min-w-0 flex-1 truncate font-medium", g.done ? "text-muted line-through" : "text-ink")}>
                    {g.title}
                  </span>
                  {g.topic && <span className="shrink-0 text-xs text-muted">{g.topic}</span>}
                </li>
              ))}
            </ul>
          )}

          {data.learning.vault.length > 0 && (
            <div className="mt-auto flex flex-wrap gap-x-3 gap-y-1.5 border-t border-line pt-3">
              {data.learning.vault.slice(0, 6).map((site) => (
                <a
                  key={site.id}
                  href={site.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-0.5 text-meta font-medium text-ink hover:underline"
                >
                  {site.name} <ArrowUpRight size={11} className="text-muted" />
                </a>
              ))}
            </div>
          )}
        </article>

        {/* 3. X Bookmarks Nudges */}
        <article className={flatCard}>
          <div className="flex items-baseline justify-between gap-2">
            <div className="flex items-baseline gap-2">
              <h3 className="text-card text-ink">X Bookmarks</h3>
              {data.bookmarks.unreadCount > 0 && (
                <span className="text-meta font-medium text-muted tabular-nums">{data.bookmarks.unreadCount} unread</span>
              )}
            </div>
            <Link href="/bookmarks" className="text-meta font-medium text-muted hover:text-ink">
              Open all →
            </Link>
          </div>

          <p className="text-sm leading-relaxed text-muted">{data.bookmarks.summary}</p>

          {data.bookmarks.nudges.length > 0 && (
            <ul className="divide-y divide-line border-t border-line">
              {data.bookmarks.nudges.slice(0, 3).map((n) => (
                <li key={n.id} className="flex flex-col gap-1 py-2.5">
                  <div className="flex items-center justify-between gap-2 text-meta">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="font-semibold text-ink capitalize">{n.category}</span>
                      {n.author && <span className="truncate text-muted">· {n.author}</span>}
                    </div>
                    <div className="flex shrink-0 items-center gap-2.5 font-medium">
                      <a href={n.url} target="_blank" rel="noreferrer" className="text-muted hover:text-ink">
                        Open ↗
                      </a>
                      <button
                        type="button"
                        disabled={mutating}
                        onClick={() => onDoneBookmark(n.id)}
                        className="text-muted hover:text-ink disabled:opacity-50"
                      >
                        Done
                      </button>
                    </div>
                  </div>
                  <p className="line-clamp-2 text-sm leading-snug text-ink">{n.message}</p>
                </li>
              ))}
            </ul>
          )}
        </article>
      </div>
    </section>
  );
}

function MetricCell({
  href,
  label,
  value,
  detail,
  dotClass,
}: {
  href: string;
  label: string;
  value: string;
  detail: string;
  dotClass: string;
}) {
  return (
    <Link
      href={href}
      className="flex flex-col gap-1 px-5 py-4 transition-colors hover:bg-hover hover:text-ink"
    >
      <span className="flex items-center gap-2 text-label font-medium text-muted">
        <span className={cn("size-1.5 rounded-full", dotClass)} />
        <span>{label}</span>
      </span>
      <span className="text-[26px] leading-tight font-semibold tracking-[-0.02em] text-ink tabular-nums">{value}</span>
      <span className="truncate text-meta text-muted">{detail}</span>
    </Link>
  );
}
