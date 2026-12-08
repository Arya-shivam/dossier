import Link from "next/link";
import type { ReactNode } from "react";

import { PAGE_CONTAINER_CLASS, PageHeader } from "@/components/page-header";
import { buttonClassName } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/status-dot";
import type { MorningBriefingData } from "@/lib/daily-briefing/data";
import type { ApplicationStatus } from "@/generated/prisma/enums";
import { cn } from "@/lib/cn";
import { DASHBOARD_PERIODS, DEFAULT_QUIET_DAYS, type DashboardFigures, type DashboardPeriod } from "@/lib/dashboard";
import type { DayPeriod } from "@/lib/greeting";
import { STATUSES } from "@/lib/status";

import { ActivityChart } from "./activity-chart";
import { FunnelChart } from "./funnel-chart";
import { Greeting } from "./greeting";
import { BriefingPanels, BriefingSync } from "./morning-briefing";
import { PeriodFilter, PeriodScoped } from "./period-filter";
import { QuietDays } from "./quiet-days";

const card = "flex flex-col rounded-panel border border-line-card bg-card";
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** One thing waiting on you outside the applications: a due follow-up, a failed sync, a work item. */
type Todo = { key: string; title: string; reason: string; action: string; href: string };

function briefingTodos(data: MorningBriefingData): Todo[] {
  return [
    ...(data.nightlyProblem
      ? [{ key: "sync", title: "The last sync had a problem", reason: data.nightlyProblem, action: "Check", href: "/settings" }]
      : []),
    ...data.outreach.dueFollowUps.map((mail) => ({
      key: mail.id,
      title: [mail.toName || mail.toEmail, mail.company].filter(Boolean).join(", "),
      reason: `Cold email follow-up is due: ${mail.subject}`,
      action: "Follow up",
      href: "/outreach",
    })),
    ...data.work.attentionItems.map((reason, index) => ({ key: `work-${index}`, title: "Work", reason, action: "Open", href: "/work" })),
  ];
}

const syncStamp = (iso: string | null, timeZone?: string) =>
  iso
    ? `Last synced ${new Date(iso).toLocaleString("en-US", { timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`
    : "Not synced yet";

/** The dashboard (DSH-1 to DSH-6): BoardUI-inspired Bento charts, 4-card KPI strip, Needs you today, Daily hub, and funnel. */
export function Dashboard({
  figures,
  firstName,
  period,
  range = "all",
  quietDays = DEFAULT_QUIET_DAYS,
  empty,
  briefing,
  timeZone,
  calendar,
  overview,
  showcase,
}: {
  /** BoardUI 2x2 Bento hero charts & recent applications grid. */
  showcase?: ReactNode;
  /** This week at a glance — 4-card BoardUI KPI strip. */
  overview?: ReactNode;
  figures: DashboardFigures;
  firstName: string;
  period: DayPeriod;
  /** The time filter (E9-8). */
  range?: DashboardPeriod;
  /** Days without news before a follow-up is suggested (E9-9). */
  quietDays?: number;
  /** No applications at all yet. */
  empty: boolean;
  /** The daily hub: work, inbox, learning, bookmarks and what they leave waiting. */
  briefing?: MorningBriefingData;
  /** The browser's zone, so the sync time reads in local time. */
  timeZone?: string;
  /** The calendar (E15-6), which the time filter doesn't scope. */
  calendar?: ReactNode;
}) {
  const { sent, heardBack } = figures;
  // The job-search line follows the time filter, so it says which period it covers.
  const within = range === "all" ? null : DASHBOARD_PERIODS.find((entry) => entry.value === range)?.label.toLowerCase();
  const todos = briefing ? briefingTodos(briefing) : [];
  const waiting = figures.attention.length + todos.length;
  const summary = [
    waiting === 0 ? "Nothing needs you right now" : plural(waiting, "thing needs you", "things need you"),
    ...(briefing ? [syncStamp(briefing.lastNightlyRunAt, timeZone)] : []),
  ].join(" · ");

  return (
    <PageHeader
      title={<Greeting name={firstName} serverPeriod={period} />}
      description={summary}
      actions={
        <>
          {briefing && <BriefingSync gmailAccountCount={briefing.email.gmailAccountCount} />}
          <Link href="/new?fresh=1" className={buttonClassName("primary", "md", "hover:text-on-primary")}>
            + New application
          </Link>
        </>
      }
    >
      <div className={cn(PAGE_CONTAINER_CLASS, "flex flex-col gap-5 pb-12")}>
        {/* BoardUI 2x2 Bento Grid (Recent applications, Lime capsule bar chart, Momentum spline, Purple heatmap) */}
        {showcase}
        {/* BoardUI 4-column KPI stat strip */}
        {overview}

        <div className={cn("grid grid-cols-1 items-start gap-5", Boolean(calendar) && "xl:grid-cols-[minmax(0,1fr)_340px]")}>
          <div className="flex min-w-0 flex-col gap-5">
            {empty && todos.length === 0 ? <Welcome /> : <NeedsYou items={figures.attention} todos={todos} quietDays={quietDays} />}
            {briefing && <BriefingPanels data={briefing} />}
            {/* A new user with something waiting still gets the way to start. */}
            {empty && todos.length > 0 && <Welcome />}
          </div>
          {calendar && <div className="min-w-0 xl:sticky xl:top-0">{calendar}</div>}
        </div>
      </div>

      {!empty && (
        <PeriodFilter period={range}>
          <div className={cn(PAGE_CONTAINER_CLASS, "flex flex-col gap-5 pb-16")}>
            <p className="text-sm text-muted">
              {sent > 0
                ? `${within ? `In the ${within} you` : "You"} sent ${plural(sent, "application", "applications")} and heard back from ${heardBack}.`
                : within
                  ? `Nothing sent in the ${within}.`
                  : "Nothing sent yet."}
            </p>
            <PeriodScoped className="grid grid-cols-1 items-start gap-5 md:grid-cols-2">
              <Funnel figures={figures} />
              <ActivityChart weeks={figures.weeks} />
              <WhereThingsStand byStatus={figures.byStatus} />
            </PeriodScoped>
          </div>
        </PeriodFilter>
      )}
    </PageHeader>
  );
}

/** "Your funnel" (DSH-2): how far every sent application got, closed ones included, as a Sankey diagram. */
function Funnel({ figures }: { figures: DashboardFigures }) {
  const { funnel, sent, heardBackPercent, reachedInterview } = figures;
  return (
    <section aria-labelledby="funnel-heading" className={`${card} col-span-full gap-6 p-6`}>
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h2 id="funnel-heading" className="text-section text-ink">
            Your funnel
          </h2>
          <p className="text-control text-muted">How far each application you&apos;ve sent has made it, and where the ones that stopped are now.</p>
        </div>
        <dl className="flex flex-wrap gap-3">
          <Figure value={String(sent)} label="sent" />
          <Figure value={heardBackPercent === null ? "None yet" : `${heardBackPercent}%`} label="heard back" />
          <Figure value={String(reachedInterview)} label="reached interview" />
        </dl>
      </div>
      <div className="rounded-[12px] border border-line-card bg-card-inner p-4 shadow-raised">
        <FunnelChart funnel={funnel} />
      </div>
    </section>
  );
}

function Figure({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex flex-col-reverse gap-0.5 rounded-[11px] border border-line-card bg-card-inner px-3.5 py-2 shadow-raised">
      <dt className="text-[11.5px] font-medium text-muted">{label}</dt>
      <dd className="text-[22px] leading-tight font-semibold text-ink tabular-nums">{value}</dd>
    </div>
  );
}

/** "Where things stand" (DSH-4): every application by its status now. */
function WhereThingsStand({ byStatus }: { byStatus: Record<ApplicationStatus, number> }) {
  const present = STATUSES.filter(({ value }) => byStatus[value] > 0);
  return (
    <section aria-labelledby="standing-heading" className={`${card} col-span-full gap-4 p-6`}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="standing-heading" className="text-section text-ink">
          Where things stand
        </h2>
        <Link href="/applications?view=board" className="text-meta font-medium text-primary-text hover:underline">
          Open board
        </Link>
      </div>
      {/* The legend below says the same in words. */}
      <div aria-hidden="true" className="flex h-3 overflow-hidden rounded-full bg-track">
        <div className="almanac-bar-expand flex h-full w-full gap-0.5">
          {present.map(({ value, color }) => (
            <span key={value} style={{ flex: byStatus[value], backgroundColor: color }} />
          ))}
        </div>
      </div>
      <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {STATUSES.map(({ value, label }) => (
          <li
            key={value}
            className={cn(
              "flex items-center gap-2 rounded-[11px] border border-line-card bg-card-inner px-3 py-2.5 text-sm shadow-raised",
              byStatus[value] > 0 ? "font-medium text-ink" : "text-muted",
            )}
          >
            <StatusDot status={value} />
            <span className="flex-1 truncate">{label}</span>
            <span className="font-semibold tabular-nums">{byStatus[value]}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** "Needs you today" (DSH-5 and the daily hub): offers, drafts, quiet applications, interviews and whatever else is waiting. */
function NeedsYou({ items, todos, quietDays }: { items: DashboardFigures["attention"]; todos: Todo[]; quietDays: number }) {
  const rows = [
    ...todos.map((todo) => ({ ...todo, soon: false, dot: <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full bg-lime" /> })),
    ...items.map((item) => ({
      key: item.id,
      title: [item.company, item.role].filter(Boolean).join(", "),
      reason: item.reason,
      action: item.action as string,
      href: `/applications/${item.id}${item.tab ? `?tab=${item.tab}` : ""}`,
      soon: Boolean(item.soon),
      dot: <StatusDot status={item.status} className="mt-1.5" />,
    })),
  ];
  // Interviews today or tomorrow go first, whatever they came from.
  rows.sort((a, b) => Number(b.soon) - Number(a.soon));
  return (
    <section aria-labelledby="attention-heading" className={`${card} min-w-0 p-5`}>
      <div className="flex items-baseline justify-between gap-3 pb-3">
        <h2 id="attention-heading" className="text-section text-ink">
          Needs you today
        </h2>
        {rows.length > 0 && (
          <span className="rounded-[7px] bg-card-inner px-2 py-0.5 text-meta font-medium text-muted shadow-raised">
            {plural(rows.length, "thing", "things")}
          </span>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="rounded-[12px] border border-line-card bg-card-inner px-4 py-4 text-sm text-muted shadow-raised">
          All caught up.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((row) => (
            <li key={row.key}>
              <Link
                href={row.href}
                className="flex items-start gap-3 rounded-[12px] border border-line-card bg-card-inner px-3.5 py-3 text-ink shadow-raised motion-safe:transition-[border-color,box-shadow] hover:border-line-strong hover:text-ink hover:shadow-page"
              >
                {row.dot}
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-field font-semibold">
                    {row.title}
                    {row.soon && (
                      <span className="ml-2 rounded-[6px] bg-amber-surface px-2 py-0.5 align-[1px] text-[11px] font-semibold text-amber-text">
                        Soon
                      </span>
                    )}
                  </span>
                  <span className="text-[13px] text-muted">{row.reason}</span>
                </span>
                <span className="flex-none self-center rounded-[8px] border border-line-control bg-card px-2.5 py-1 text-meta font-medium text-ink max-sm:hidden">
                  {row.action} →
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <div className="pt-2">
        <QuietDays days={quietDays} />
      </div>
    </section>
  );
}

/** Before the first application: where to begin. */
function Welcome() {
  return (
    <Panel>
      <h2 className="text-section">Welcome to Almanac</h2>
      <p className="text-sm text-muted">
        Start with your profile: your roles, skills and education are what every tailored resume and cover letter is built from.
        Then paste a job posting, and your funnel and next steps will show up here.
      </p>
      <div className="flex flex-wrap items-center gap-3 pt-1">
        <Link href="/profile" className={buttonClassName("secondary")}>
          Fill in your profile
        </Link>
        <Link href="/new?fresh=1" className={buttonClassName("primary", "md", "hover:text-on-primary")}>
          + New application
        </Link>
      </div>
    </Panel>
  );
}

function Panel({ children }: { children: ReactNode }) {
  return <div className={`${card} max-w-[640px] items-start gap-3 p-6`}>{children}</div>;
}
