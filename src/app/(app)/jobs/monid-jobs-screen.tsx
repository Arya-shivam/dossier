"use client";

import { ArrowUpDown, Globe2, KeyRound, Loader2 } from "lucide-react";
import Link from "next/link";
import { useId, useMemo, useRef, useState, useTransition, type FormEvent } from "react";

import { PageContainer, PageHeader } from "@/components/page-header";
import { toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import type { DiscoveredOpportunity, DiscoverySource } from "@/lib/discovery";
import { matchesRecencyFilter, postedAgeInfo, sortPostingsByRecency, type RecencyFilter } from "@/lib/job-search/search";
import type { ProfileKeywordSource } from "@/lib/job-search/profile-keywords";
import { JOB_KEY_UNREADABLE, MONID_KEY_URL, type JobKeyState } from "@/lib/job-search/sources";
import { MONID_CHANNELS, monidJobsInputSchema, type MonidJobSearchInput, type MonidJobsQuote, type MonidJobsSearch } from "@/lib/monid-job-search";
import { suggestMonidRoles } from "@/lib/monid-x-posts";

import { getMonidQuote, runMonidSearch, saveMonidApiKey, saveMonidOpportunity } from "./monid-actions";

const destinationLabels = { form: "Application form", careers: "Application link", dm: "Direct message" } as const;
const evidenceLabels = { post: "Original post", job: "Job listing", "search-result": "Indexed search snippet" } as const;
const sourceLabels: Record<DiscoverySource, string> = {
  x: "X", linkedin: "LinkedIn", indeed: "Indeed", careers: "Company careers",
  greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", "job-portal": "Job portal",
};
const money = (amount: number) => `$${amount.toFixed(6).replace(/0+$/, "").replace(/\.$/, "")}`;
type ReviewQuote = MonidJobsQuote & { dailyCostUsd: number; runsPerDay: number; input: MonidJobSearchInput; usedProfileFallback?: boolean };
const postKey = (post: DiscoveredOpportunity) => `${post.source}:${post.externalId}`;
type MonidSortOrder = "recent" | "original";

/** Evidence remains local to this review screen until a person explicitly saves a role. */
export function MonidJobsScreen({
  configured,
  keyState,
  defaultKeywords,
  defaultKeywordsSource,
}: {
  configured: boolean;
  keyState?: JobKeyState;
  defaultKeywords?: string;
  defaultKeywordsSource?: ProfileKeywordSource;
}) {
  const [isConfigured, setIsConfigured] = useState(configured);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [apiKeyError, setApiKeyError] = useState<string>();
  const [savingKey, setSavingKey] = useState(false);
  const [query, setQuery] = useState("");
  const [location, setLocation] = useState("");
  const [country, setCountry] = useState("");
  const [sources, setSources] = useState<DiscoverySource[]>(() => MONID_CHANNELS.map((channel) => channel.id));
  const [runsPerDay, setRunsPerDay] = useState("5");
  const [queryError, setQueryError] = useState<string>();
  const [error, setError] = useState<string>();
  const [quote, setQuote] = useState<ReviewQuote | null>(null);
  const [search, setSearch] = useState<(MonidJobsSearch & { query: string; reviewKey: number }) | null>(null);
  const [reviewSource, setReviewSource] = useState<DiscoverySource | "all">("all");
  const [recencyFilter, setRecencyFilter] = useState<RecencyFilter>("all");
  const [sortBy, setSortBy] = useState<MonidSortOrder>("recent");
  const [visibleCount, setVisibleCount] = useState(10);
  const [mountedIds, setMountedIds] = useState<Set<string>>(() => new Set());
  const [operation, setOperation] = useState<"quote" | "search">();
  const [pending, startTransition] = useTransition();
  const resultHeadingId = useId();
  const reviewKey = useRef(0);
  const now = useMemo(() => new Date(), [search?.reviewKey]);
  const fallbackKeywords = defaultKeywords?.trim() ?? "";

  const invalidateQuote = () => {
    setQuote(null);
    setError(undefined);
    setQueryError(undefined);
  };

  const handleSaveApiKey = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingKey) return;
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      setApiKeyError("Paste your Monid API key first.");
      return;
    }
    setApiKeyError(undefined);
    setSavingKey(true);
    try {
      const result = toastResult(await saveMonidApiKey({ value: trimmed }));
      if (!result.ok) {
        setApiKeyError(result.error);
        return;
      }
      setApiKeyInput("");
      setIsConfigured(true);
    } catch {
      setApiKeyError("Couldn't save your Monid API key. Please try again.");
    } finally {
      setSavingKey(false);
    }
  };

  const submitQuote = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || !isConfigured) return;
    const usedProfileFallback = !query.trim() && Boolean(fallbackKeywords);
    const effectiveQuery = query.trim() || fallbackKeywords;
    const parsed = monidJobsInputSchema.safeParse({
      query: effectiveQuery,
      location: location || undefined,
      country: country || undefined,
      sources,
    });
    if (!parsed.success) {
      setQueryError(
        !effectiveQuery
          ? "Enter keywords or add skills/a resume in your Profile first."
          : parsed.error.issues[0]?.message ?? "Enter keywords and select at least one source.",
      );
      return;
    }
    const dailyRuns = Number(runsPerDay);
    if (!Number.isInteger(dailyRuns) || dailyRuns < 1 || dailyRuns > 1000) {
      setError("Enter a whole number of searches per day between 1 and 1,000.");
      return;
    }
    setQueryError(undefined);
    setError(undefined);
    setQuote(null);
    setOperation("quote");
    startTransition(async () => {
      try {
        const result = await getMonidQuote({ ...parsed.data, runsPerDay: dailyRuns });
        if (!result.ok) {
          setError(result.error);
          return;
        }
        const resolvedQuery = result.data.resolvedQuery || parsed.data.query;
        setQuote({
          ...result.data,
          input: { ...parsed.data, query: resolvedQuery },
          usedProfileFallback,
        });
      } catch {
        setError("The free price request was interrupted. No paid search was requested.");
      }
    });
  };

  const availableQuoteRuns = quote ? quote.runs.filter((run) => run.quotedCostUsd !== null) : [];
  const unavailableQuoteRuns = quote ? quote.runs.filter((run) => run.quotedCostUsd === null) : [];
  const canStartQuotedBatch = Boolean(quote?.ready && availableQuoteRuns.length > 0);

  const searchWithQuote = () => {
    if (pending || !isConfigured || !quote || !canStartQuotedBatch) return;
    const approved = quote;
    const availableSources = approved.runs.filter((run) => run.quotedCostUsd !== null).map((run) => run.source);
    if (!availableSources.length) return;
    setOperation("search");
    setError(undefined);
    // Every paid search needs a fresh explicit approval, including after a partial failure.
    setQuote(null);
    startTransition(async () => {
      try {
        const result = await runMonidSearch({
          ...approved.input,
          sources: availableSources,
          approvedQuoteUsd: approved.quotedCostUsd,
        });
        if (!result.ok) {
          setError(result.error);
          return;
        }
        const ordered = sortPostingsByRecency(result.data.posts);
        setSearch({ ...result.data, query: approved.input.query, reviewKey: ++reviewKey.current });
        setReviewSource("all");
        setRecencyFilter("all");
        setSortBy("recent");
        setVisibleCount(10);
        setMountedIds(new Set(ordered.slice(0, 10).map(postKey)));
      } catch {
        setError("The search request was interrupted and may have used Monid credits. Check your Monid runs before starting another paid search.");
      }
    });
  };

  const orderedPosts = useMemo(() => {
    if (!search) return [];
    return sortBy === "recent" ? sortPostingsByRecency(search.posts) : search.posts;
  }, [search, sortBy]);

  const filteredPosts = useMemo(
    () =>
      orderedPosts.filter((post) => {
        if (reviewSource !== "all" && post.source !== reviewSource) return false;
        if (!matchesRecencyFilter(post.postedAt, now, recencyFilter)) return false;
        return true;
      }),
    [orderedPosts, reviewSource, recencyFilter, now],
  );

  const displayedIds = useMemo(() => new Set(filteredPosts.slice(0, visibleCount).map(postKey)), [filteredPosts, visibleCount]);

  const applyView = (source: DiscoverySource | "all", recency: RecencyFilter, sort: MonidSortOrder, count: number) => {
    setReviewSource(source);
    setRecencyFilter(recency);
    setSortBy(sort);
    setVisibleCount(count);
    const base = search ? (sort === "recent" ? sortPostingsByRecency(search.posts) : search.posts) : [];
    const next = base
      .filter((post) => (source === "all" || post.source === source) && matchesRecencyFilter(post.postedAt, now, recency))
      .slice(0, count);
    // Keep visited cards mounted so filtering never loses unsaved edits or save confirmations.
    setMountedIds((current) => new Set([...current, ...next.map(postKey)]));
  };

  const fallbackLabel =
    defaultKeywordsSource === "resume-skills"
      ? "resume skills"
      : defaultKeywordsSource === "profile-skills"
        ? "profile skills"
        : "profile role";

  return (
    <>
      <PageHeader
        title="Monid job search"
        description="Search hiring posts, job listings and indexed careers pages; review the evidence before saving a role."
        actions={<Link href="/jobs/opportunities" className={buttonClassName("secondary", "sm")}>Opportunities</Link>}
      />
      <PageContainer>
        <section className="flex flex-col gap-6" aria-label="Monid job discovery">
          {!isConfigured && (
            <form
              onSubmit={(event) => void handleSaveApiKey(event)}
              noValidate
              aria-label="Add Monid API key"
              className="flex flex-col gap-3.5 rounded-card border border-line-card bg-card p-5"
            >
              <div className="flex items-start gap-2.5">
                <KeyRound size={16} className="mt-0.5 shrink-0 text-ink" aria-hidden="true" />
                <div className="flex flex-col gap-1">
                  <h2 className="text-sm font-semibold text-ink">Add your Monid API key</h2>
                  <p className="text-meta text-muted">
                    Paste your key below to start searching right away — stored encrypted locally in Almanac. You can also manage or test it anytime in{" "}
                    <Link href="/settings?section=jobs" className="underline underline-offset-2 hover:text-ink">
                      Open job search settings
                    </Link>
                    .
                  </p>
                </div>
              </div>
              <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end">
                <Input
                  label="Monid API key"
                  type="password"
                  autoComplete="off"
                  value={apiKeyInput}
                  onChange={(event) => {
                    setApiKeyInput(event.target.value);
                    if (apiKeyError) setApiKeyError(undefined);
                  }}
                  placeholder="Paste your Monid API key"
                  error={apiKeyError ?? (keyState === "unreadable" ? JOB_KEY_UNREADABLE : undefined)}
                  hint={
                    <>
                      Get a key from{" "}
                      <a href={MONID_KEY_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-ink">
                        monid.ai
                      </a>
                      .
                    </>
                  }
                  className="flex-1"
                />
                <Button type="submit" disabled={savingKey || !apiKeyInput.trim()} className="min-h-10 sm:mb-6">
                  {savingKey ? "Saving…" : "Save API key"}
                </Button>
              </div>
            </form>
          )}

          <form role="search" aria-label="Search jobs with Monid" noValidate onSubmit={submitQuote} className="flex flex-col gap-4 rounded-card border border-line-card bg-card p-5">
            <fieldset disabled={!isConfigured || pending} className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <legend className="sr-only">Search terms</legend>
              <Input
                label="Keywords"
                name="query"
                placeholder={fallbackKeywords ? `Leave blank to use ${fallbackLabel}: ${fallbackKeywords}` : "Backend engineer, TypeScript, fintech"}
                value={query}
                onChange={(event) => { setQuery(event.target.value); invalidateQuote(); }}
                maxLength={200}
                required={!fallbackKeywords}
                error={queryError}
                hint={
                  fallbackKeywords
                    ? `Leave blank to use ${fallbackLabel} (“${fallbackKeywords}”). Only keywords, location and country are sent.`
                    : "Only search keywords, location and country are sent. No profile or resume."
                }
                className="sm:col-span-2"
              />
              <Input label="Location (optional)" name="location" value={location} maxLength={100}
                onChange={(event) => { setLocation(event.target.value); invalidateQuote(); }} placeholder="Bengaluru or remote" />
              <Input label="Country (optional)" name="country" value={country} maxLength={2}
                onChange={(event) => { setCountry(event.target.value); invalidateQuote(); }} placeholder="in, gb or us" hint="Two-letter code. Defaults to us when blank." />
            </fieldset>
            <fieldset disabled={!isConfigured || pending} className="flex flex-col gap-3 border-t border-line pt-4">
              <legend className="mb-1 text-sm font-semibold text-ink">Search channels · up to 10 results per selected channel</legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {MONID_CHANNELS.map((channel) => {
                  const checked = sources.includes(channel.id);
                  return (
                    <label
                      key={channel.id}
                      className={cn(
                        "flex min-h-11 cursor-pointer items-start gap-2.5 rounded-control border px-3 py-2 text-sm transition-colors hover:border-line-strong",
                        checked ? "border-line-strong bg-selected" : "border-line bg-card",
                      )}
                    >
                      <input type="checkbox" name="sources" value={channel.id} checked={checked} className="mt-1"
                        onChange={(event) => {
                          setSources((current) => event.target.checked ? [...current, channel.id] : current.filter((source) => source !== channel.id));
                          invalidateQuote();
                        }} />
                      <span><span className="font-semibold text-ink">{channel.label}</span><span className="block text-xs text-muted">{channel.description}</span></span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
            <div className="flex flex-col items-start justify-between gap-3 border-t border-line pt-4 sm:flex-row sm:items-end">
              <Input label="Searches per day for cost estimate" name="runsPerDay" type="number" min={1} max={1000} step={1}
                value={runsPerDay} disabled={!isConfigured || pending}
                onChange={(event) => { setRunsPerDay(event.target.value); invalidateQuote(); }}
                hint="Planning only. Searches are manual; no daily schedule is created." />
              <Button type="submit" variant="secondary" disabled={!isConfigured || pending || !sources.length} className="min-h-11 sm:mb-6">
                {pending && operation === "quote" ? (
                  <>
                    <Loader2 size={14} className="mr-1.5 animate-spin" />
                    Getting current prices…
                  </>
                ) : (
                  "Get current price · free"
                )}
              </Button>
            </div>
            <p className="text-meta text-muted">X, LinkedIn and Indeed use dedicated search providers. Company careers, Greenhouse, Lever, Ashby and other portals use indexed web search, not direct coverage of every employer. Results may be partial indexed snippets, not full descriptions or guaranteed open vacancies.</p>
            <p className="text-meta text-muted">The quote is checked again before spending and must not exceed your approval or $0.05 USD. Actual charges are shown separately; upstream billing can differ. No automatic paid retries or pagination. Saving creates an opportunity, never an application, email or submission.</p>
            {error && <p role="alert" className="text-sm font-medium text-error">{error}</p>}
          </form>

          {quote && (
            <section aria-label="Current Monid price" className="flex flex-col gap-3 rounded-card border border-line-card bg-card p-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-card text-ink">Current price before search</h2>
                {quote.usedProfileFallback && (
                  <span className="text-meta text-muted">
                    Keywords from {fallbackLabel}: <strong className="text-ink">“{quote.input.query}”</strong>
                  </span>
                )}
              </div>
              <ul className="grid grid-cols-1 gap-x-6 divide-y divide-line border-y border-line text-sm sm:grid-cols-2 sm:divide-y-0">
                {quote.runs.map((run) => (
                  <li key={run.source} className="flex flex-wrap justify-between gap-x-4 gap-y-1 border-b border-line py-2 last:border-b-0">
                    <span className="font-medium text-ink">{sourceLabels[run.source]}</span>
                    <span className="tabular-nums text-muted">{run.quotedCostUsd === null ? "Price unavailable" : `${money(run.quotedCostUsd)} USD`}</span>
                    {run.error && <span className="w-full text-error">{run.error}</span>}
                  </li>
                ))}
              </ul>
              <p className="text-sm text-ink">
                Quoted batch: <strong className="tabular-nums">{money(quote.quotedCostUsd)} USD</strong>
                {!canStartQuotedBatch
                  ? " for available quotes only; this batch cannot start."
                  : unavailableQuoteRuns.length > 0
                    ? ` across ${availableQuoteRuns.length} available ${availableQuoteRuns.length === 1 ? "channel" : "channels"} (skipping ${unavailableQuoteRuns.map((run) => sourceLabels[run.source]).join(", ")}).`
                    : ""}
              </p>
              <p className="text-sm text-muted">
                Daily planning estimate at {quote.runsPerDay} searches/day:{" "}
                <strong className="text-ink tabular-nums">{money(quote.dailyCostUsd)} USD/day</strong>
                {!canStartQuotedBatch ? " (incomplete)" : unavailableQuoteRuns.length > 0 ? " (available channels only)" : ""}. Prices can change; no automatic searches are scheduled.
              </p>
              <Button disabled={!isConfigured || pending || !canStartQuotedBatch} onClick={searchWithQuote} className="min-h-11 self-start">
                {unavailableQuoteRuns.length > 0 && canStartQuotedBatch
                  ? `Approve ${money(quote.quotedCostUsd)} USD and search ${availableQuoteRuns.length} available ${availableQuoteRuns.length === 1 ? "channel" : "channels"}`
                  : `Approve ${money(quote.quotedCostUsd)} USD and search`}
              </Button>
            </section>
          )}

          {/* Clean flat search loader for Monid */}
          {pending && operation === "search" && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-line-card bg-card px-5 py-3.5">
                <div className="flex items-center gap-3">
                  <Loader2 size={16} className="shrink-0 animate-spin text-ink" />
                  <div className="flex flex-col gap-0.5">
                    <span className="text-sm font-semibold text-ink">
                      Searching {sources.length} Monid channels{query ? ` for “${query}”` : ""}…
                    </span>
                    <span className="text-meta text-muted">Collecting results across selected boards and sorting newest first</span>
                  </div>
                </div>
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted">
                  <span className="size-1.5 animate-pulse rounded-full bg-fresh" aria-hidden="true" />
                  Searching
                </span>
              </div>
              <div aria-hidden="true" className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="flex animate-pulse flex-col gap-3 rounded-card border border-line-card bg-card p-5">
                    <div className="flex gap-3">
                      <div className="h-3.5 w-24 rounded bg-hover" />
                      <div className="h-3.5 w-20 rounded bg-hover" />
                    </div>
                    <div className="h-5 w-3/4 rounded bg-hover" />
                    <div className="h-4 w-1/2 rounded bg-hover" />
                    <div className="h-12 w-full rounded bg-hover" />
                  </div>
                ))}
              </div>
            </div>
          )}

          <p role="status" className="sr-only">{pending ? operation === "search" ? "Searching selected channels. This may spend Monid credits." : "Getting free current quotes." : search ? `${search.posts.length} results in the last completed search.` : ""}</p>
          <div className={cn("flex flex-col gap-5", pending && operation === "search" && "opacity-45")} aria-busy={pending && operation === "search" || undefined}>
            {search ? (
              <>
                <div className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h2 id={resultHeadingId} className="font-serif text-section text-ink">Opportunities to review</h2>
                    <p className="break-words text-sm text-muted">
                      <strong className="text-ink tabular-nums">{search.posts.length}</strong> {search.posts.length === 1 ? "result" : "results"} for “{search.query}” · {search.costIncomplete ? "Known charges" : "Actual search cost"}: <span className="font-medium text-ink tabular-nums">{money(search.costUsd)} USD</span> · Quoted: <span className="tabular-nums">{money(search.quotedCostUsd)} USD</span>
                    </p>
                  </div>
                  {search.costIncomplete && <p role="alert" className="text-sm text-error">Some charges are unknown. The known total is not the final cost; check the Monid run history before another paid search.</p>}
                  {search.runs.some((run) => run.error) && <p role="alert" className="text-sm text-error">One or more channels failed. Available results are shown below; failed channels are not an empty successful search.</p>}
                  <ul aria-label="Channel costs and outcomes" className="flex flex-wrap gap-2 text-xs">
                    {search.runs.map((run) => (
                      <li key={run.source} className="rounded-control border border-line bg-card px-2.5 py-1">
                        <span className="font-semibold text-ink">{sourceLabels[run.source]}</span> · {run.costUsd === null ? "Charge unknown" : `${money(run.costUsd)} USD charged`} · {money(run.quotedCostUsd)} USD quoted
                        {run.runId && <span className="text-muted"> · Run {run.runId}</span>}
                        {run.error ? <span className="block text-error">{run.error}</span> : <span className="text-muted"> · Completed</span>}
                      </li>
                    ))}
                  </ul>
                  <p className="text-xs text-muted">Evidence is a search snapshot, not verification that a vacancy is still open. Unsaved results are not kept after leaving this screen.</p>

                  {!!search.posts.length && (
                    <div className="flex flex-wrap items-center justify-between gap-3 border-y border-line py-2.5 text-sm">
                      <div className="flex flex-wrap items-center gap-3">
                        <label className="flex items-center gap-2 text-meta font-medium text-muted">
                          <Globe2 size={13} />
                          <span>Review source</span>
                          <select
                            value={reviewSource}
                            onChange={(event) => applyView(event.target.value as DiscoverySource | "all", recencyFilter, sortBy, 10)}
                            className="rounded-control border border-line-field bg-input px-2.5 py-1 text-xs font-medium text-ink"
                          >
                            <option value="all">All sources</option>
                            {MONID_CHANNELS.filter((channel) => search.posts.some((post) => post.source === channel.id)).map((channel) => (
                              <option key={channel.id} value={channel.id}>{channel.label}</option>
                            ))}
                          </select>
                        </label>

                        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter Monid results by posted time">
                          {(
                            [
                              { id: "all", label: "All" },
                              { id: "24h", label: "≤ 24h" },
                              { id: "3d", label: "≤ 3d" },
                              { id: "7d", label: "≤ 7d" },
                            ] as const
                          ).map((chip) => {
                            const active = recencyFilter === chip.id;
                            return (
                              <button
                                key={chip.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => applyView(reviewSource, chip.id, sortBy, 10)}
                                className={cn(
                                  "inline-flex items-center gap-1.5 rounded-control px-2.5 py-1 text-xs transition-colors",
                                  active
                                    ? "bg-selected font-semibold text-ink"
                                    : "font-medium text-muted hover:bg-hover hover:text-ink",
                                )}
                              >
                                {chip.id === "24h" && active && <span className="size-1.5 rounded-full bg-fresh" aria-hidden="true" />}
                                {chip.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-3 text-meta">
                        <label className="flex items-center gap-1.5 text-muted">
                          <ArrowUpDown size={13} />
                          <span>Sort</span>
                          <select
                            aria-label="Sort Monid results"
                            value={sortBy}
                            onChange={(event) => applyView(reviewSource, recencyFilter, event.target.value as MonidSortOrder, visibleCount)}
                            className="rounded-control border border-line-field bg-input px-2 py-1 text-xs font-medium text-ink"
                          >
                            <option value="recent">Newest posted first</option>
                            <option value="original">Original order</option>
                          </select>
                        </label>
                        <span className="text-muted">Showing {Math.min(visibleCount, filteredPosts.length)} of {filteredPosts.length} · filtering is free</span>
                      </div>
                    </div>
                  )}
                </div>
                {!search.posts.length ? (
                  <p className="rounded-card border border-line-card bg-card p-5 text-sm text-muted">{search.runs.some((run) => run.error) ? "No reviewable results were returned. Review the channel failures above." : "No results matched this query."} Change your search and get a new quote before another paid run.</p>
                ) : (
                  <>
                    <ul key={search.reviewKey} className="grid grid-cols-1 gap-4 xl:grid-cols-2" aria-labelledby={resultHeadingId}>
                      {orderedPosts.filter((post) => mountedIds.has(postKey(post))).map((post) => <PostReview key={postKey(post)} post={post} now={now} hidden={!displayedIds.has(postKey(post))} />)}
                    </ul>
                    {visibleCount < filteredPosts.length && <Button variant="secondary" className="self-start" onClick={() => applyView(reviewSource, recencyFilter, sortBy, visibleCount + 10)}>Show more results · no new search</Button>}
                  </>
                )}
              </>
            ) : !pending ? <p className="rounded-card border border-line-card bg-card p-5 text-sm text-muted">Get a free current quote, then approve a search across your selected channels. Review the source and published destinations, edit provider-supplied role facts, and save each role separately. Nothing is saved automatically.</p> : null}
          </div>
        </section>
      </PageContainer>
    </>
  );
}

function PostReview({ post, now, hidden }: { post: DiscoveredOpportunity; now: Date; hidden: boolean }) {
  const [roles, setRoles] = useState(() => {
    const titles = post.title ? [post.title] : post.source === "x" ? suggestMonidRoles({ ...post, postId: post.externalId }) : [];
    return (titles.length ? titles : [""]).map((title, index) => ({ id: index, title }));
  });
  const nextRoleId = useRef(roles.length);
  const headingId = useId();
  const targets = post.targets ?? [];
  const age = postedAgeInfo(post.postedAt, now);

  return (
    <li hidden={hidden} className="min-w-0">
      <article aria-labelledby={headingId} className="flex h-full flex-col gap-4 rounded-card border border-line-card bg-card p-5">
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="inline-flex items-center gap-1.5 font-semibold text-ink">
                <span className="size-1.5 rounded-full bg-office" aria-hidden="true" />
                <span>{sourceLabels[post.source]}</span>
              </span>
              <span className="text-faint" aria-hidden="true">·</span>
              <span className="text-muted">Fetched via Monid</span>
              <span className="text-faint" aria-hidden="true">·</span>
              <span className="text-muted">{evidenceLabels[post.evidenceKind]}</span>
            </div>
            {post.postedAt ? (
              <span
                className={cn(
                  "inline-flex items-center gap-1.5",
                  age.freshness === "fresh" ? "font-semibold text-fresh" : "text-muted",
                )}
              >
                {age.freshness === "fresh" && <span className="size-1.5 rounded-full bg-fresh" aria-hidden="true" />}
                <time dateTime={post.postedAt}>{age.label}</time>
              </span>
            ) : (
              <span className="text-muted">Publication time not supplied</span>
            )}
          </div>
          <h3 id={headingId} className="text-card text-ink">{post.title || post.author || "Title and author not supplied"}</h3>
          <p className="text-sm font-medium text-muted">{[post.company, post.location, post.author].filter(Boolean).join(" · ") || "No company, location or author supplied"}</p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta">
            <a href={post.sourceUrl} target="_blank" rel="noopener noreferrer" className="break-all font-medium underline underline-offset-2 hover:text-primary-text">View source on {sourceLabels[post.source]}<span className="sr-only"> (opens in a new tab)</span></a>
          </div>
        </div>
        <div className="flex flex-col gap-2 border-t border-line pt-3.5">
          <h4 className="text-label font-semibold text-muted">{post.evidenceKind === "search-result" ? "Indexed snippet · partial evidence" : post.evidenceKind === "post" ? "Original post text" : "Provider listing text"}</h4>
          <blockquote className="rounded-control bg-paper p-3 text-sm leading-relaxed whitespace-pre-wrap break-words text-document">{post.text}</blockquote>
          {post.evidenceKind === "search-result" && <p className="text-xs text-muted">This is indexed search evidence, not a verified full job description. Open the source to confirm the role and whether applications are still open.</p>}
        </div>
        <div className="flex flex-col gap-2 text-sm">
          <h4 className="text-label font-semibold text-muted">Published application destinations</h4>
          {targets.length ? (
            <ul className="flex flex-col gap-1.5">
              {targets.map((target, index) => (
                <li key={`${target.kind}-${index}`}>
                  {target.kind === "email" ? <span className="break-all font-medium text-ink">Email · {target.address}</span> : (
                    <a href={target.url} target="_blank" rel="noopener noreferrer" className="break-all font-medium underline underline-offset-2 hover:text-primary-text">{destinationLabels[target.kind]} · {target.url}<span className="sr-only"> (opens in a new tab)</span></a>
                  )}
                </li>
              ))}
            </ul>
          ) : <p className="text-meta text-muted">No explicit application destination was supplied. Check the source; no email address or DM destination is inferred.</p>}
          <p className="text-xs text-muted">Destinations are separate from source evidence. Check which role each destination applies to before applying yourself.</p>
        </div>
        <div className="mt-auto flex flex-col gap-3 border-t border-line pt-3.5">
          <h4 className="text-sm font-semibold text-ink">Roles to save</h4>
          <p className="text-meta text-muted">Review provider facts and conservative title suggestions. Split multiple roles with Add role; each save keeps its own identity and original evidence.</p>
          {!roles.length && <p className="text-sm text-muted">No roles selected. Add a role to save an opportunity from this source.</p>}
          {roles.map((role) => <RoleReview key={role.id} post={post} initialTitle={role.title} onRemove={() => setRoles((current) => current.filter((entry) => entry.id !== role.id))} />)}
          <Button variant="secondary" size="sm" className="min-h-11 self-start" onClick={() => {
            const id = nextRoleId.current++;
            setRoles((current) => [...current, { id, title: "" }]);
          }}>Add role</Button>
        </div>
      </article>
    </li>
  );
}

function RoleReview({ post, initialTitle, onRemove }: { post: DiscoveredOpportunity; initialTitle: string; onRemove: () => void }) {
  const [title, setTitle] = useState(initialTitle);
  const [company, setCompany] = useState(post.company ?? "");
  const [location, setLocation] = useState(post.location ?? "");
  const [savedId, setSavedId] = useState<string>();
  const [dismissed, setDismissed] = useState(false);
  const [error, setError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<"title" | "company" | "location", string>>>({});
  const [pending, startTransition] = useTransition();
  const roleId = useId();

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || savedId) return;
    if (!title.trim()) {
      setFieldErrors({ title: "Enter a role title before saving." });
      return;
    }
    setFieldErrors({});
    setError(undefined);
    startTransition(async () => {
      try {
        const result = toastResult(await saveMonidOpportunity({ post, title, company, location }));
        if (!result.ok) {
          setError(result.error);
          setFieldErrors({ title: result.fieldErrors?.title?.[0], company: result.fieldErrors?.company?.[0], location: result.fieldErrors?.location?.[0] });
          return;
        }
        setSavedId(result.data.postingId);
        setDismissed(result.data.dismissed);
      } catch {
        setError("The save request was interrupted. Check Opportunities before saving this role again; saving the same title reuses its existing identity.");
      }
    });
  };

  return (
    <form onSubmit={save} noValidate aria-label={`Review role: ${title || "Untitled role"}`} aria-busy={pending || undefined} className="flex flex-col gap-4 border-t border-line pt-4">
      <fieldset disabled={pending || Boolean(savedId)} className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
        <legend className="sr-only">Role details</legend>
        <Input id={`${roleId}-title`} label="Role title" name="title" value={title} onChange={(event) => setTitle(event.target.value)} required maxLength={500} error={fieldErrors.title} className="sm:col-span-2" />
        <Input id={`${roleId}-company`} label="Company (optional)" name="company" value={company} onChange={(event) => setCompany(event.target.value)} maxLength={300} error={fieldErrors.company} hint="Leave blank when the source does not name it." />
        <Input id={`${roleId}-location`} label="Location (optional)" name="location" value={location} onChange={(event) => setLocation(event.target.value)} maxLength={300} error={fieldErrors.location} hint="Leave blank when the source does not specify it." />
      </fieldset>
      {error && <p role="alert" className="text-sm text-error">{error}</p>}
      <div className="flex flex-wrap items-center gap-3">
        {savedId ? <p role="status" className="text-sm">{dismissed ? "This role was already dismissed and stays dismissed." : "Saved or already kept."} <Link href="/jobs/opportunities" className="underline underline-offset-2 hover:text-primary-text">{dismissed ? "Open Opportunities" : "View in Opportunities"}</Link>. Existing snapshots stay unchanged; no application was created.</p> : (
          <Button type="submit" variant="secondary" size="sm" disabled={pending} className="min-h-11">{pending ? "Saving opportunity…" : "Save opportunity"}</Button>
        )}
        <Button variant="text" size="sm" disabled={pending} onClick={onRemove} aria-label={`Remove role ${title || "untitled"} from review`} className="min-h-11">Remove role</Button>
      </div>
    </form>
  );
}
