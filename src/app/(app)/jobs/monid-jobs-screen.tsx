"use client";

import Link from "next/link";
import { useId, useMemo, useRef, useState, useTransition, type FormEvent } from "react";

import { PageHeader } from "@/components/page-header";
import { toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { DiscoveredOpportunity, DiscoverySource } from "@/lib/discovery";
import { MONID_CHANNELS, monidJobsInputSchema, type MonidJobSearchInput, type MonidJobsQuote, type MonidJobsSearch } from "@/lib/monid-job-search";
import { suggestMonidRoles } from "@/lib/monid-x-posts";

import { getMonidQuote, runMonidSearch, saveMonidOpportunity } from "./monid-actions";

const destinationLabels = { form: "Application form", careers: "Application link", dm: "Direct message" } as const;
const evidenceLabels = { post: "Original post", job: "Job listing", "search-result": "Indexed search snippet" } as const;
const sourceLabels: Record<DiscoverySource, string> = {
  x: "X", linkedin: "LinkedIn", indeed: "Indeed", careers: "Company careers",
  greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", "job-portal": "Job portal",
};
const money = (amount: number) => `$${amount.toFixed(6).replace(/0+$/, "").replace(/\.$/, "")}`;
type ReviewQuote = MonidJobsQuote & { dailyCostUsd: number; runsPerDay: number; input: MonidJobSearchInput };
const postKey = (post: DiscoveredOpportunity) => `${post.source}:${post.externalId}`;

/** Evidence remains local to this review screen until a person explicitly saves a role. */
export function MonidJobsScreen({ configured }: { configured: boolean }) {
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
  const [visibleCount, setVisibleCount] = useState(10);
  const [mountedIds, setMountedIds] = useState<Set<string>>(() => new Set());
  const [operation, setOperation] = useState<"quote" | "search">();
  const [pending, startTransition] = useTransition();
  const resultHeadingId = useId();
  const reviewKey = useRef(0);

  const invalidateQuote = () => {
    setQuote(null);
    setError(undefined);
    setQueryError(undefined);
  };

  const submitQuote = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || !configured) return;
    const parsed = monidJobsInputSchema.safeParse({ query, location: location || undefined, country: country || undefined, sources });
    if (!parsed.success) {
      setQueryError(parsed.error.issues[0]?.message ?? "Enter keywords and select at least one source.");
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
        setQuote({ ...result.data, input: parsed.data });
      } catch {
        setError("The free price request was interrupted. No paid search was requested.");
      }
    });
  };

  const searchWithQuote = () => {
    if (pending || !configured || !quote?.ready) return;
    const approved = quote;
    setOperation("search");
    setError(undefined);
    // Every paid search needs a fresh explicit approval, including after a partial failure.
    setQuote(null);
    startTransition(async () => {
      try {
        const result = await runMonidSearch({ ...approved.input, approvedQuoteUsd: approved.quotedCostUsd });
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setSearch({ ...result.data, query: approved.input.query, reviewKey: ++reviewKey.current });
        setReviewSource("all");
        setVisibleCount(10);
        setMountedIds(new Set(result.data.posts.slice(0, 10).map(postKey)));
      } catch {
        setError("The search request was interrupted and may have used Monid credits. Check your Monid runs before starting another paid search.");
      }
    });
  };

  const filteredPosts = useMemo(() => search?.posts.filter((post) => reviewSource === "all" || post.source === reviewSource) ?? [], [search, reviewSource]);
  const displayedIds = useMemo(() => new Set(filteredPosts.slice(0, visibleCount).map(postKey)), [filteredPosts, visibleCount]);
  const review = (source: DiscoverySource | "all", count: number) => {
    setReviewSource(source);
    setVisibleCount(count);
    const next = search?.posts.filter((post) => source === "all" || post.source === source).slice(0, count) ?? [];
    // Keep visited cards mounted so filtering never loses unsaved edits or save confirmations.
    setMountedIds((current) => new Set([...current, ...next.map(postKey)]));
  };

  return (
    <>
      <PageHeader
        title="Monid job search"
        description="Search hiring posts, job listings and indexed careers pages; review the evidence before saving a role."
        actions={<Link href="/jobs/opportunities" className={buttonClassName("secondary", "sm")}>Opportunities</Link>}
      />
      <section className="flex flex-col gap-6 px-5 pb-16 sm:px-10" aria-label="Monid job discovery">
        <form role="search" aria-label="Search jobs with Monid" noValidate onSubmit={submitQuote} className="flex flex-col gap-4">
          <fieldset disabled={!configured || pending} className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
            <legend className="sr-only">Search terms</legend>
            <Input label="Keywords" name="query" placeholder="Backend engineer, TypeScript, fintech" value={query}
              onChange={(event) => { setQuery(event.target.value); invalidateQuote(); }} maxLength={200} required error={queryError}
              hint="Only search keywords, location and country are sent. No profile or resume." className="sm:col-span-2" />
            <Input label="Location (optional)" name="location" value={location} maxLength={100}
              onChange={(event) => { setLocation(event.target.value); invalidateQuote(); }} placeholder="Bengaluru or remote" />
            <Input label="Country (optional)" name="country" value={country} maxLength={2}
              onChange={(event) => { setCountry(event.target.value); invalidateQuote(); }} placeholder="in, gb or us" hint="Two-letter code. Defaults to us when blank." />
          </fieldset>
          <fieldset disabled={!configured || pending} className="flex flex-col gap-3">
            <legend className="mb-2 text-sm font-medium">Search channels · up to 10 results per selected channel</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {MONID_CHANNELS.map((channel) => (
                <label key={channel.id} className="flex min-h-11 cursor-pointer items-start gap-2 text-sm">
                  <input type="checkbox" name="sources" value={channel.id} checked={sources.includes(channel.id)} className="mt-1"
                    onChange={(event) => {
                      setSources((current) => event.target.checked ? [...current, channel.id] : current.filter((source) => source !== channel.id));
                      invalidateQuote();
                    }} />
                  <span><span className="font-medium">{channel.label}</span><span className="block text-xs text-muted">{channel.description}</span></span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-end">
            <Input label="Searches per day for cost estimate" name="runsPerDay" type="number" min={1} max={1000} step={1}
              value={runsPerDay} disabled={!configured || pending}
              onChange={(event) => { setRunsPerDay(event.target.value); invalidateQuote(); }}
              hint="Planning only. Searches are manual; no daily schedule is created." />
            <Button type="submit" variant="secondary" disabled={!configured || pending || !sources.length} className="min-h-11 sm:mb-6">
              {pending && operation === "quote" ? "Getting current prices…" : "Get current price · free"}
            </Button>
          </div>
          <p className="text-sm text-muted">X, LinkedIn and Indeed use dedicated search providers. Company careers, Greenhouse, Lever, Ashby and other portals use indexed web search, not direct coverage of every employer. Results may be partial indexed snippets, not full descriptions or guaranteed open vacancies.</p>
          <p className="text-sm text-muted">The quote is checked again before spending and must not exceed your approval or $0.05 USD. Actual charges are shown separately; upstream billing can differ. No automatic paid retries or pagination. Saving creates an opportunity, never an application, email or submission.</p>
          {!configured && <p className="text-sm">Monid is selected, but the server needs MONID_API_KEY before searching. <Link href="/settings?section=jobs" className="underline underline-offset-2 hover:text-primary-text">Open job search settings</Link>.</p>}
          {error && <p role="alert" className="text-sm text-error">{error}</p>}
        </form>
        {quote && (
          <section aria-label="Current Monid price" className="flex flex-col gap-3 rounded-panel border border-line-card bg-card p-5">
            <h2 className="text-base font-medium">Current price before search</h2>
            <ul className="flex flex-col gap-2 text-sm">
              {quote.runs.map((run) => (
                <li key={run.source} className="flex flex-wrap justify-between gap-x-4 gap-y-1">
                  <span>{sourceLabels[run.source]}</span>
                  <span className="tabular-nums">{run.quotedCostUsd === null ? "Price unavailable" : `${money(run.quotedCostUsd)} USD`}</span>
                  {run.error && <span className="w-full text-error">{run.error}</span>}
                </li>
              ))}
            </ul>
            <p className="text-sm">Quoted batch: <strong className="tabular-nums">{money(quote.quotedCostUsd)} USD</strong>{!quote.ready && " for available quotes only; this batch cannot start."}</p>
            <p className="text-sm">Daily planning estimate at {quote.runsPerDay} searches/day: <strong className="tabular-nums">{money(quote.dailyCostUsd)} USD/day</strong>{!quote.ready && " (incomplete)"}. Prices can change; no automatic searches are scheduled.</p>
            <Button disabled={!configured || pending || !quote.ready} onClick={searchWithQuote} className="min-h-11 self-start">Approve {money(quote.quotedCostUsd)} USD and search</Button>
          </section>
        )}
        <p role="status" className="sr-only">{pending ? operation === "search" ? "Searching selected channels. This may spend Monid credits." : "Getting free current quotes." : search ? `${search.posts.length} results in the last completed search.` : ""}</p>
        <div className="flex flex-col gap-5" aria-busy={pending && operation === "search" || undefined}>
          {search ? (
            <>
              <div className="flex flex-col gap-2">
                <h2 id={resultHeadingId} className="font-serif text-section">Opportunities to review</h2>
                <p className="break-words text-sm">{search.posts.length} {search.posts.length === 1 ? "result" : "results"} for “{search.query}” · {search.costIncomplete ? "Known charges" : "Actual search cost"}: <span className="tabular-nums">{money(search.costUsd)} USD</span> · Quoted: <span className="tabular-nums">{money(search.quotedCostUsd)} USD</span></p>
                {search.costIncomplete && <p role="alert" className="text-sm text-error">Some charges are unknown. The known total is not the final cost; check the Monid run history before another paid search.</p>}
                {search.runs.some((run) => run.error) && <p role="alert" className="text-sm text-error">One or more channels failed. Available results are shown below; failed channels are not an empty successful search.</p>}
                <ul aria-label="Channel costs and outcomes" className="flex flex-col gap-2 text-sm">
                  {search.runs.map((run) => (
                    <li key={run.source} className="break-words">
                      <span className="font-medium">{sourceLabels[run.source]}</span> · {run.costUsd === null ? "Charge unknown" : `${money(run.costUsd)} USD charged`} · {money(run.quotedCostUsd)} USD quoted
                      {run.runId && <span className="break-all text-xs text-muted"> · Run {run.runId}</span>}
                      {run.error ? <span className="block text-error">{run.error}</span> : <span className="text-muted"> · Completed</span>}
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-muted">Evidence is a search snapshot, not verification that a vacancy is still open. Unsaved results are not kept after leaving this screen.</p>
                {!!search.posts.length && (
                  <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
                    <label className="flex items-center gap-3">Review source
                    <select value={reviewSource} onChange={(event) => review(event.target.value as DiscoverySource | "all", 10)} className="rounded-control border border-line bg-card px-3 py-2">
                      <option value="all">All sources</option>
                      {MONID_CHANNELS.filter((channel) => search.posts.some((post) => post.source === channel.id)).map((channel) => <option key={channel.id} value={channel.id}>{channel.label}</option>)}
                    </select>
                    </label>
                    <span className="text-muted">Showing {Math.min(visibleCount, filteredPosts.length)} of {filteredPosts.length} · filtering is free</span>
                  </div>
                )}
              </div>
              {!search.posts.length ? (
                <p className="rounded-panel border border-line-card bg-card p-6 text-sm text-muted">{search.runs.some((run) => run.error) ? "No reviewable results were returned. Review the channel failures above." : "No results matched this query."} Change your search and get a new quote before another paid run.</p>
              ) : (
                <>
                  <ul key={search.reviewKey} className="flex flex-col gap-5" aria-labelledby={resultHeadingId}>
                    {search.posts.filter((post) => mountedIds.has(postKey(post))).map((post) => <PostReview key={postKey(post)} post={post} hidden={!displayedIds.has(postKey(post))} />)}
                  </ul>
                  {visibleCount < filteredPosts.length && <Button variant="secondary" className="self-start" onClick={() => review(reviewSource, visibleCount + 10)}>Show more results · no new search</Button>}
                </>
              )}
            </>
          ) : <p className="rounded-panel border border-line-card bg-card p-6 text-sm text-muted">Get a free current quote, then approve a search across your selected channels. Review the source and published destinations, edit provider-supplied role facts, and save each role separately. Nothing is saved automatically.</p>}
        </div>
      </section>
    </>
  );
}

function PostReview({ post, hidden }: { post: DiscoveredOpportunity; hidden: boolean }) {
  const [roles, setRoles] = useState(() => {
    const titles = post.title ? [post.title] : post.source === "x" ? suggestMonidRoles({ ...post, postId: post.externalId }) : [];
    return (titles.length ? titles : [""]).map((title, index) => ({ id: index, title }));
  });
  const nextRoleId = useRef(roles.length);
  const headingId = useId();
  const targets = post.targets ?? [];

  return (
    <li hidden={hidden}>
      <article aria-labelledby={headingId} className="flex flex-col gap-5 rounded-panel border border-line-card bg-card p-5 sm:p-6">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded bg-subtle px-2 py-1">{sourceLabels[post.source]}</span>
            <span>{evidenceLabels[post.evidenceKind]}</span>
          </div>
          <h3 id={headingId} className="text-base font-medium">{post.title || post.author || "Title and author not supplied"}</h3>
          <p className="text-sm text-muted">{[post.company, post.location, post.author].filter(Boolean).join(" · ") || "No company, location or author supplied"}</p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <a href={post.sourceUrl} target="_blank" rel="noopener noreferrer" className="break-all underline underline-offset-2 hover:text-primary-text">View source on {sourceLabels[post.source]}<span className="sr-only"> (opens in a new tab)</span></a>
            {post.postedAt ? <span className="text-muted">Published <time dateTime={post.postedAt}>{post.postedAt}</time></span> : <span className="text-muted">Publication time not supplied</span>}
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <h4 className="text-sm font-medium">{post.evidenceKind === "search-result" ? "Indexed snippet · partial evidence" : post.evidenceKind === "post" ? "Original post text" : "Provider listing text"}</h4>
          <blockquote className="text-sm leading-relaxed whitespace-pre-wrap break-words text-document">{post.text}</blockquote>
          {post.evidenceKind === "search-result" && <p className="text-xs text-muted">This is indexed search evidence, not a verified full job description. Open the source to confirm the role and whether applications are still open.</p>}
        </div>
        <div className="flex flex-col gap-2 text-sm">
          <h4 className="font-medium">Published application destinations</h4>
          {targets.length ? (
            <ul className="flex flex-col gap-2">
              {targets.map((target, index) => (
                <li key={`${target.kind}-${index}`}>
                  {target.kind === "email" ? <span className="break-all">Email · {target.address}</span> : (
                    <a href={target.url} target="_blank" rel="noopener noreferrer" className="break-all underline underline-offset-2 hover:text-primary-text">{destinationLabels[target.kind]} · {target.url}<span className="sr-only"> (opens in a new tab)</span></a>
                  )}
                </li>
              ))}
            </ul>
          ) : <p className="text-muted">No explicit application destination was supplied. Check the source; no email address or DM destination is inferred.</p>}
          <p className="text-xs text-muted">Destinations are separate from source evidence. Check which role each destination applies to before applying yourself.</p>
        </div>
        <div className="flex flex-col gap-4">
          <h4 className="text-sm font-medium">Roles to save</h4>
          <p className="text-sm text-muted">Review provider facts and conservative title suggestions. Split multiple roles with Add role; each save keeps its own identity and original evidence.</p>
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
