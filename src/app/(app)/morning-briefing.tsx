"use client";

import { ArrowUpRight, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";

import { SyncRangePicker } from "@/components/sync-range-picker";
import { toastResult } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { BookmarkStatus } from "@/generated/prisma/enums";
import { cn } from "@/lib/cn";
import {
  runNightlyBriefingAction,
  toggleLearningGoalAction,
  updateBookmarkStatusAction,
} from "@/lib/daily-briefing/actions";
import type { MorningBriefingData } from "@/lib/daily-briefing/data";
import { checkInbox } from "@/lib/google/actions";
import type { SyncRangeInput } from "@/lib/sync-range";

/** The one sync on the dashboard: Gmail first (when connected), then GitHub, learning, bookmarks and the digests. */
export function BriefingSync({ gmailAccountCount }: { gmailAccountCount: number }) {
  const router = useRouter();
  const [range, setRange] = useState<SyncRangeInput>({ preset: "7d" });
  const [syncing, startSync] = useTransition();

  const onSync = () =>
    startSync(async () => {
      if (gmailAccountCount > 0) toastResult(await checkInbox({ range }));
      toastResult(await runNightlyBriefingAction({ range }));
      router.refresh();
    });

  return (
    <>
      <SyncRangePicker value={range} onChange={setRange} disabled={syncing} ariaLabel="Dashboard sync range" />
      <Button variant="secondary" onClick={onSync} disabled={syncing}>
        <RefreshCw size={14} aria-hidden="true" className={cn(syncing && "motion-safe:animate-spin")} />
        {syncing ? "Syncing…" : "Sync"}
      </Button>
    </>
  );
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** A dashboard block: its name, its numbers in one line, a link to the whole thing, then the rows. */
function Panel({ title, facts, href, children }: { title: string; facts: string; href: string; children: ReactNode }) {
  const id = `panel-${title.toLowerCase()}`;
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col rounded-panel border border-line-card bg-card p-5">
      <div className="flex items-baseline justify-between gap-3 pb-3">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
          <h2 id={id} className="text-card text-ink">
            {title}
          </h2>
          <p className="text-meta text-muted tabular-nums">{facts}</p>
        </div>
        <Link href={href} aria-label={`View all in ${title}`} className="shrink-0 text-meta font-medium text-primary-text hover:underline">
          View all →
        </Link>
      </div>
      <div className="flex flex-1 flex-col rounded-[12px] border border-line-card bg-card-inner px-4 py-1 shadow-raised">
        {children}
      </div>
    </section>
  );
}

/** An empty panel says why in one sentence, with the way to fix it if there is one. */
function Empty({ children, href, action }: { children: ReactNode; href?: string; action?: string }) {
  return (
    <p className="py-3 text-sm text-muted">
      {children}{" "}
      {href && (
        <Link href={href} className="font-medium text-primary-text hover:underline">
          {action}
        </Link>
      )}
    </p>
  );
}

/** Work, inbox, learning and bookmarks: each capped to a few rows, the rest a click away. */
export function BriefingPanels({ data }: { data: MorningBriefingData }) {
  const router = useRouter();
  const [mutating, startMutating] = useTransition();
  const { work, email, learning, bookmarks, outreach, dailyJobs } = data;

  const onToggleGoal = (id: string, done: boolean) =>
    startMutating(async () => {
      if (toastResult(await toggleLearningGoalAction({ id, done })).ok) router.refresh();
    });

  const onDoneBookmark = (id: string) =>
    startMutating(async () => {
      if (toastResult(await updateBookmarkStatusAction({ id, status: BookmarkStatus.DONE })).ok) router.refresh();
    });

  const areas = [
    {
      name: "Office",
      href: "/work?area=office",
      highlights: work.officeHighlights,
      facts: `${plural(work.officeCommits, "commit")} · ${plural(work.openPrs, "open PR")}`,
    },
    {
      name: "Personal",
      href: "/work?area=personal",
      highlights: work.personalHighlights,
      facts: `${plural(work.personalCommits, "commit")} · ${plural(work.openIssues, "open issue")}`,
    },
  ];

  return (
    <div className="@container">
      <div className="grid grid-cols-1 items-stretch gap-4 @min-[620px]:grid-cols-2">
        <Panel title="Work" facts={plural(work.accountCount, "GitHub account")} href="/work">
        {work.accountCount === 0 ? (
          <Empty href="/settings?section=github" action="Connect GitHub">
            No GitHub account connected.
          </Empty>
        ) : (
          areas.map((area) => (
            <div key={area.name} className="border-t border-line py-3 first:border-t-0">
              <h3 className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium text-ink">
                <Link href={area.href} className="hover:underline">
                  {area.name}
                </Link>
                <span className="text-meta font-normal text-muted tabular-nums">{area.facts}</span>
              </h3>
              {area.highlights.length === 0 ? (
                <p className="mt-1 text-sm text-muted">Nothing recorded yet.</p>
              ) : (
                <ul className="mt-1 flex flex-col gap-1">
                  {area.highlights.slice(0, 3).map((item, i) => (
                    <li key={i} className="line-clamp-2 text-sm text-ink">
                      {item}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))
        )}
      </Panel>

      <Panel
        title="Inbox"
        facts={`${plural(email.usefulEmails.length, "useful email")}${email.spamRescuedCount > 0 ? ` · ${email.spamRescuedCount} rescued from Spam` : ""}`}
        href="/inbox"
      >
        {email.usefulEmails.length === 0 ? (
          email.gmailAccountCount === 0 ? (
            <Empty href="/settings?section=google" action="Connect Gmail">
              No Gmail account connected.
            </Empty>
          ) : (
            <Empty>No useful new email in the last 36 hours.</Empty>
          )
        ) : (
          <ul>
            {email.usefulEmails.slice(0, 4).map((m) => (
              <li key={m.id} className="-mx-2 border-t border-line first:border-t-0">
                <Link
                  href={m.applicationId ? `/applications/${m.applicationId}?tab=conversation` : "/inbox"}
                  className="block rounded-[8px] px-2 py-2.5 text-ink hover:bg-hover hover:text-ink"
                >
                  <span className="flex items-center gap-2 text-sm font-medium">
                    <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-lime" />
                    <span className="truncate">{m.from}</span>
                    {m.fromSpam && <span className="shrink-0 text-meta font-normal text-warning">Was in Spam</span>}
                  </span>
                  <span className="mt-0.5 line-clamp-1 pl-3.5 text-meta text-muted">{m.summary}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {(outreach.repliedCount > 0 || dailyJobs.length > 0) && (
          <p className="mt-auto flex flex-wrap gap-x-4 border-t border-line py-2.5 text-meta font-medium">
            {outreach.repliedCount > 0 && (
              <Link href="/outreach" className="text-primary-text hover:underline">
                {plural(outreach.repliedCount, "cold email reply", "cold email replies")} →
              </Link>
            )}
            {dailyJobs.length > 0 && (
              <Link href="/agent" className="text-primary-text hover:underline">
                {plural(dailyJobs.length, "job pick")} today →
              </Link>
            )}
          </p>
        )}
      </Panel>

      <Panel
        title="Learning"
        facts={`${plural(learning.openGoals.filter((g) => !g.done).length, "open goal")} · ${plural(learning.vault.length, "vault site")}`}
        href="/learning"
      >
        {learning.openGoals.length === 0 ? (
          <Empty href="/learning" action="Add a goal">
            No weekly goals yet.
          </Empty>
        ) : (
          <ul>
            {learning.openGoals.slice(0, 4).map((g) => (
              <li key={g.id} className="border-t border-line first:border-t-0">
                <label className="flex cursor-pointer items-center gap-2.5 py-2.5 text-sm">
                  <input
                    type="checkbox"
                    checked={g.done}
                    disabled={mutating}
                    onChange={() => onToggleGoal(g.id, !g.done)}
                    className="size-4 cursor-pointer accent-primary"
                  />
                  <span className={cn("min-w-0 flex-1 truncate", g.done ? "text-muted line-through" : "text-ink")}>{g.title}</span>
                  {g.topic && <span className="shrink-0 text-meta text-muted">{g.topic}</span>}
                </label>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-auto">
          {learning.suggestedNextStep && (
            <p className="border-t border-line py-2.5 text-sm text-muted">
              <span className="font-medium text-ink">Next: </span>
              {learning.suggestedNextStep}
            </p>
          )}
          {learning.vault.length > 0 && (
            <div className="flex flex-wrap gap-x-4 gap-y-1.5 border-t border-line py-2.5">
              {learning.vault.slice(0, 6).map((site) => (
                <a
                  key={site.id}
                  href={site.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-0.5 text-meta font-medium text-ink hover:text-primary-text hover:underline"
                >
                  {site.name} <ArrowUpRight size={11} aria-hidden="true" className="text-muted" />
                </a>
              ))}
            </div>
          )}
        </div>
      </Panel>

      <Panel
        title="Bookmarks"
        facts={`${bookmarks.unreadCount} unread${bookmarks.hiringCount > 0 ? ` · ${plural(bookmarks.hiringCount, "hiring lead")}` : ""}`}
        href="/bookmarks"
      >
        {bookmarks.nudges.length === 0 ? (
          <Empty>{bookmarks.summary}</Empty>
        ) : (
          <ul>
            {bookmarks.nudges.slice(0, 3).map((n) => (
              <li key={n.id} className="border-t border-line py-2.5 first:border-t-0">
                <p className="line-clamp-2 text-sm text-ink">{n.message}</p>
                <div className="mt-1 flex items-center gap-3 text-meta text-muted">
                  <span className="min-w-0 flex-1 truncate">
                    <span className="capitalize">{n.category}</span>
                    {n.author && ` · ${n.author}`}
                  </span>
                  <a href={n.url} target="_blank" rel="noreferrer" className="font-medium text-ink hover:underline">
                    Open ↗
                  </a>
                  <button
                    type="button"
                    disabled={mutating}
                    onClick={() => onDoneBookmark(n.id)}
                    className="font-medium text-ink hover:underline disabled:opacity-50"
                  >
                    Done
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      </div>
    </div>
  );
}
