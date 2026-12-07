"use client";

import { Clock, Loader2, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";

import { ArbeitsagenturNote } from "@/components/arbeitsagentur-note";
import { PAGE_CONTAINER_CLASS, PageHeader } from "@/components/page-header";
import { toast, toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import type { Country } from "@/lib/job-search/countries";
import {
  POSTED_WITHIN,
  searchHref,
  searchRunHref,
  viewHref,
  type JobSource,
  type JobsView,
  type PastSearchDay,
  type PostedWithin,
  type SearchProblem as Problem,
  type SearchQuery,
  type ShownPosting,
  type StoredSearch,
} from "@/lib/job-search/search";
import { SOURCE_INFO } from "@/lib/job-search/sources";

import { acceptArbeitsagenturNote, runJobSearch } from "./actions";
import { PastSearches } from "./past-searches";
import { PostingResults } from "./posting-results";
import { RemoteOnlyField, SearchFields, uncoveredCountry } from "./search-fields";

export type JobsScreenProps = {
  /** The source chosen in Settings; null while job search is off. */
  source: JobSource | null;
  /** The Bundesagentur für Arbeit is chosen, but its note isn't accepted yet: it isn't searched until then (#223). */
  arbeitsagenturNote?: boolean;
  /** Score opens a Claude chat, which scores through the connector (#221). */
  scoreInClaude?: boolean;
  /** Every country by name, named on the server. */
  countries: readonly Country[];
  /** The search, past searches, or the Saved or Dismissed postings. */
  view: JobsView;
  /** What the form starts from: the open search, else the last one, else the profile's. */
  query: SearchQuery;
  /** The kept search that's open (E14-10): the one in the URL, else the latest. */
  search: StoredSearch | null;
  /** The URL names a search that's no longer kept. */
  missingSearch?: boolean;
  /** The Saved or Dismissed postings, in those views. */
  kept?: ShownPosting[];
  /** Past searches by day, in that view. */
  history?: PastSearchDay[];
  /** How many searches, saved and dismissed postings there are, for the tabs. */
  counts: { searches: number; saved: number; dismissed: number };
  /** Now, from the server, so "3 days ago" reads the same on both sides. */
  today: string;
};

const SETTINGS_HREF = "/settings?section=jobs";

const QUICK_RECENCY: { value: PostedWithin; short: string }[] = [
  { value: "day", short: "Under 24h" },
  { value: "3days", short: "Past 3d" },
  { value: "week", short: "Past week" },
  { value: "month", short: "Past month" },
  { value: "any", short: "Any time" },
];

/** Find jobs (E14-6, E14-7, E14-10): the search form and a kept search's postings, past searches, or the postings kept from them. */
export function JobsScreen({
  source,
  arbeitsagenturNote = false,
  scoreInClaude = false,
  countries,
  view,
  query,
  search,
  missingSearch = false,
  kept = [],
  history = [],
  counts,
  today,
}: JobsScreenProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [activeQuery, setActiveQuery] = useState<SearchQuery | null>(null);
  // A search that didn't work, with what was asked, for Try again.
  const [failed, setFailed] = useState<{ problem: Problem; query: SearchQuery } | null>(null);
  const headerProps = {
    title: "Find jobs",
    description: `Search ${source ? SOURCE_INFO[source].name : "for jobs"}, then start an application from a posting you like.`,
    actions: <Link href="/jobs/opportunities" className={buttonClassName("secondary", "sm")}>Opportunities</Link>,
  };

  if (view === "history") {
    return (
      <PageHeader {...headerProps}>
        <ViewTabs view={view} counts={counts} />
        <PastSearches days={history} countries={countries} />
      </PageHeader>
    );
  }

  if (view !== "search") {
    return (
      <PageHeader {...headerProps}>
        <ViewTabs view={view} counts={counts} />
        <PostingResults key={view} mode={view} postings={kept} today={today} scoreInClaude={scoreInClaude} />
      </PageHeader>
    );
  }

  if (!source) {
    return (
      <PageHeader {...headerProps}>
        <ViewTabs view={view} counts={counts} />
        <NoSource />
      </PageHeader>
    );
  }

  // Each search is kept and gets its own history entry, so Back returns to it without asking the source again.
  const run = (next: SearchQuery) => {
    setActiveQuery(next);
    startTransition(async () => {
      const result = await runJobSearch({ query: next });
      if (!result.ok) return void toast(result.error);
      if (!result.data.ok) return void setFailed({ problem: result.data, query: next });
      setFailed(null);
      router.push(searchRunHref(result.data.id), { scroll: false });
    });
  };

  const acceptArbeitsagentur = async () => {
    const result = toastResult(await acceptArbeitsagenturNote({}));
    if (result.ok) {
      setFailed(null);
      router.refresh();
    }
    return result.ok;
  };

  return (
    <PageHeader {...headerProps}>
      <ViewTabs view={view} counts={counts} />
      {arbeitsagenturNote && (
        <div className={cn(PAGE_CONTAINER_CLASS, "pb-5")}>
          <ArbeitsagenturNote accepted={false} onAccept={acceptArbeitsagentur} />
        </div>
      )}
      <SearchForm source={source} countries={countries} query={query} pending={pending} onSearch={run} />
      {/* Announces each new set of results; the list itself is replaced. */}
      <p role="status" className="sr-only">
        {pending ? "Searching…" : failed ? failed.problem.message : search ? `${search.postings.length} postings found.` : ""}
      </p>

      {/* Prominent live search progress indicator + skeletons while fetching */}
      {pending && (
        <SearchLoadingState
          sourceName={SOURCE_INFO[source].name}
          keywords={activeQuery?.keywords || query.keywords}
          postedWithin={activeQuery?.postedWithin ?? query.postedWithin}
        />
      )}

      <div className={cn("flex flex-1 flex-col motion-safe:transition-opacity", pending && "pointer-events-none opacity-45")} aria-busy={pending || undefined}>
        {failed ? (
          <SearchProblem problem={failed.problem.problem} message={failed.problem.message} onRetry={() => run(failed.query)} />
        ) : search ? (
          <PostingResults
            key={search.id}
            mode="search"
            search={search}
            today={today}
            scoreInClaude={scoreInClaude}
            onSearchAgain={() => run(search.query)}
            searching={pending}
          />
        ) : !pending ? (
          <div className={cn(PAGE_CONTAINER_CLASS, "pb-16")}>
            <div className="rounded-panel border border-line-card bg-card p-6 text-sm text-muted">
              {missingSearch
                ? "That search is no longer kept. Search again, or open one from Past searches."
                : "Search for a role, a skill or a company. Every search is kept with what it found, so you can come back to it without spending another search."}
            </div>
          </div>
        ) : null}
      </div>
    </PageHeader>
  );
}

function SearchLoadingState({
  sourceName,
  keywords,
  postedWithin,
}: {
  sourceName: string;
  keywords: string;
  postedWithin: PostedWithin;
}) {
  const windowLabel = POSTED_WITHIN.find((o) => o.value === postedWithin)?.label ?? "Any time";
  return (
    <div className={cn(PAGE_CONTAINER_CLASS, "flex flex-col gap-5 pb-8")}>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-line-card bg-card px-5 py-3.5">
        <div className="flex items-center gap-3">
          <Loader2 size={16} className="shrink-0 animate-spin text-ink" />
          <div className="flex flex-col gap-0.5">
            <span className="text-sm font-semibold text-ink">
              Searching {sourceName}{keywords ? ` for “${keywords}”` : ""}…
            </span>
            <span className="text-meta text-muted">
              Fetching latest postings ({windowLabel.toLowerCase()}) and sorting newest first
            </span>
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted">
          <span className="size-1.5 animate-pulse rounded-full bg-fresh" aria-hidden="true" />
          In progress
        </span>
      </div>

      <div aria-hidden="true" className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(360px,460px)_minmax(0,1fr)]">
        <div className="flex flex-col gap-2">
          {Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="flex animate-pulse flex-col gap-2.5 rounded-card border border-line-card bg-card p-4">
              <div className="flex items-center justify-between gap-3">
                <div className="h-4 w-3/5 rounded bg-hover" />
                <div className="h-4 w-14 rounded bg-hover" />
              </div>
              <div className="h-3.5 w-2/5 rounded bg-hover" />
              <div className="flex gap-3 pt-1">
                <div className="h-3 w-16 rounded bg-hover" />
                <div className="h-3 w-20 rounded bg-hover" />
              </div>
            </div>
          ))}
        </div>
        <div className="hidden animate-pulse flex-col gap-4 rounded-card border border-line-card bg-card p-7 lg:flex">
          <div className="h-6 w-2/3 rounded bg-hover" />
          <div className="h-4 w-1/2 rounded bg-hover" />
          <div className="flex gap-3">
            <div className="h-3.5 w-24 rounded bg-hover" />
            <div className="h-3.5 w-28 rounded bg-hover" />
            <div className="h-3.5 w-20 rounded bg-hover" />
          </div>
          <div className="mt-2 flex flex-col gap-2 border-t border-line pt-4">
            <div className="h-3.5 w-full rounded bg-hover" />
            <div className="h-3.5 w-11/12 rounded bg-hover" />
            <div className="h-3.5 w-4/5 rounded bg-hover" />
            <div className="h-3.5 w-3/4 rounded bg-hover" />
          </div>
        </div>
      </div>
    </div>
  );
}

function SearchForm({
  source,
  countries,
  query,
  pending,
  onSearch,
}: {
  source: JobSource;
  countries: readonly Country[];
  query: SearchQuery;
  pending: boolean;
  onSearch: (query: SearchQuery) => void;
}) {
  const [form, setForm] = useState(query);
  const [errors, setErrors] = useState<{ keywords?: string; country?: string }>({});
  // Back and forward change the URL's search; the form follows.
  const [shown, setShown] = useState(query);
  if (searchHref(query) !== searchHref(shown)) {
    setShown(query);
    setForm(query);
    setErrors({});
  }

  const set = (patch: Partial<SearchQuery>) => setForm((current) => ({ ...current, ...patch }));
  const uncovered = uncoveredCountry(source, form, countries);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const problems = {
      keywords: form.keywords.trim() ? undefined : "Type what you're looking for.",
      country: form.country ? uncovered : "Choose a country.",
    };
    setErrors(problems);
    if (problems.keywords || problems.country) return;
    onSearch({ ...form, keywords: form.keywords.trim(), place: form.place.trim() });
  };

  return (
    <div className={cn(PAGE_CONTAINER_CLASS, "pb-6")}>
      <form
        role="search"
        aria-label="Search postings"
        noValidate
        onSubmit={submit}
        className="grid grid-cols-1 items-start gap-x-4 gap-y-4 rounded-card border border-line-card bg-card p-5 sm:grid-cols-2 lg:grid-cols-[2fr_1.4fr_1.2fr_0.9fr_1fr]"
      >
        <SearchFields value={form} onChange={set} source={source} countries={countries} errors={errors} />

        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-line pt-4 sm:col-span-2 lg:col-span-5">
          <div className="flex flex-wrap items-center gap-4">
            <RemoteOnlyField value={form} onChange={set} source={source} />
            <div className="flex flex-wrap items-center gap-1">
              <span className="mr-1 inline-flex items-center gap-1 text-label font-medium text-muted">
                <Clock size={12} /> Freshness:
              </span>
              {QUICK_RECENCY.map((option) => {
                const active = form.postedWithin === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => set({ postedWithin: option.value })}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-control px-2.5 py-1 text-xs transition-colors",
                      active
                        ? "bg-selected font-semibold text-ink"
                        : "font-medium text-muted hover:bg-hover hover:text-ink",
                    )}
                  >
                    {active && option.value === "day" && (
                      <span className="size-1.5 rounded-full bg-fresh" aria-hidden="true" />
                    )}
                    {option.short}
                  </button>
                );
              })}
            </div>
          </div>

          <Button type="submit" aria-disabled={pending || undefined} className="min-w-[120px]">
            {pending ? (
              <>
                <Loader2 size={14} className="mr-1.5 animate-spin" />
                Searching…
              </>
            ) : (
              <>
                <Search size={14} className="mr-1.5" />
                Search
              </>
            )}
          </Button>
        </div>
      </form>
    </div>
  );
}

/** Search, Past searches (E14-10), Saved and Dismissed (E14-7), with how many each holds. */
function ViewTabs({ view, counts }: { view: JobsView; counts: { searches: number; saved: number; dismissed: number } }) {
  const tabs = [
    // The latest search, as it was kept.
    { view: "search", label: "Search", href: "/jobs", count: null },
    { view: "history", label: "Past searches", href: viewHref("history"), count: counts.searches },
    { view: "saved", label: "Saved", href: viewHref("saved"), count: counts.saved },
    { view: "dismissed", label: "Dismissed", href: viewHref("dismissed"), count: counts.dismissed },
  ] as const;
  return (
    <div className={cn(PAGE_CONTAINER_CLASS, "pb-5")}>
      <nav aria-label="Find jobs views" className="-mb-px flex flex-wrap items-center gap-6 border-b border-line">
        {tabs.map((tab) => {
          const active = tab.view === view;
          return (
            <Link
              key={tab.view}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative -mb-px flex items-baseline gap-1.5 border-b-2 pb-3 text-sm font-medium motion-safe:transition-[color,border-color] motion-safe:duration-200",
                active
                  ? "border-ink text-ink hover:text-ink"
                  : "border-transparent text-muted hover:text-ink",
              )}
            >
              {tab.label}
              {tab.count !== null && (
                <span className={cn("text-xs font-medium tabular-nums motion-safe:transition-colors motion-safe:duration-200", active ? "text-ink" : "text-muted")}>
                  {tab.count}
                </span>
              )}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

/** Before a source is chosen: where to set one up. */
function NoSource() {
  return (
    <div className={cn(PAGE_CONTAINER_CLASS, "pb-16")}>
      <div className="flex max-w-[680px] flex-col items-start gap-3 rounded-panel border border-line-card bg-card p-7">
        <h2 className="font-serif text-section text-ink">Choose where to search</h2>
        <p className="text-sm leading-relaxed text-muted">
          Find jobs searches one job source for you, such as JSearch (LinkedIn, Indeed and more) or Adzuna. Pick one in Settings. Until then,
          nothing is sent anywhere.
        </p>
        <Link href={SETTINGS_HREF} className={buttonClassName("primary", "md", "mt-1 hover:text-on-primary")}>
          Set up job search
        </Link>
      </div>
    </div>
  );
}

/** A search that didn't work, and what to do about it. */
function SearchProblem({ problem, message, onRetry }: { problem: Problem["problem"]; message: string; onRetry: () => void }) {
  const toSettings = problem === "no-key" || problem === "key" || problem === "country" || problem === "changed" || problem === "off";
  return (
    <div className={cn(PAGE_CONTAINER_CLASS, "pb-16")}>
      <div role="alert" className="flex max-w-[680px] flex-col items-start gap-3 rounded-panel border border-line-card bg-card px-7 py-6">
        <p className="text-sm font-medium text-ink">{message}</p>
        {toSettings ? (
          <Link href={SETTINGS_HREF} className={buttonClassName("secondary", "sm")}>
            Open Settings → Job search
          </Link>
        ) : problem === "unavailable" ? (
          <Button variant="secondary" size="sm" onClick={onRetry}>
            Try again
          </Button>
        ) : null}
      </div>
    </div>
  );
}
