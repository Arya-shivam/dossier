"use client";

import { ArrowUpDown, Building2, Clock, Globe2, MapPin } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";

import { PAGE_CONTAINER_CLASS } from "@/components/page-header";
import { ScoreBadge } from "@/components/score-badge";
import { linksAttribution, SourceAttribution } from "@/components/source-attribution";
import { toast, toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { useJob } from "@/hooks/use-job";
import { openPendingTab, sendPendingTab } from "@/lib/claude-tab";
import { cn } from "@/lib/cn";
import { fitBand, type PostingFit } from "@/lib/fit";
import type { JobView } from "@/lib/jobs/runner";
import {
  matchesRecencyFilter,
  postedAgeInfo,
  postedAgo,
  postingKey,
  sortPostingsByRecency,
  type FoundPosting,
  type PostingState,
  type RecencyFilter,
  type ShownPosting,
  type StoredSearch,
} from "@/lib/job-search/search";
import { arbeitsagenturPage, SOURCE_INFO } from "@/lib/job-search/sources";

import { dismissFoundPosting, loadFullText, restorePosting, savePostingForLater, showMorePostings, startScoringPosting, unsavePosting } from "./actions";
import { useStartApplication } from "./use-start-application";

/** Narrow windows show the posting above the list. */
const NARROW = "(max-width: 1023px)";

type SortOrder = "recent" | "relevance" | "score";

export type PostingResultsProps = {
  today: string;
  /** Score opens a Claude chat, which scores through the connector: it's on, and Dossier has no AI model of its own (#221). */
  scoreInClaude?: boolean;
} & (
  | {
      mode: "search";
      /** The kept search (E14-10). */
      search: StoredSearch;
      /** Runs the same search anew, as a new kept search. */
      onSearchAgain: () => void;
      searching: boolean;
    }
  | { mode: "saved" | "dismissed"; postings: ShownPosting[] }
);

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function freshnessTextClass(freshness: ReturnType<typeof postedAgeInfo>["freshness"]): string {
  if (freshness === "fresh") return "font-semibold text-fresh";
  if (freshness === "recent") return "font-medium text-ink";
  return "text-muted";
}

function displayPostedLabel(postedAt: string | null, now: Date): string {
  const info = postedAgeInfo(postedAt, now);
  if (info.hoursAgo !== null && info.hoursAgo < 24) return info.label;
  return postedAgo(postedAt, now) || "Date unknown";
}

/**
 * Postings in a list, and the selected one's whole text beside it, or above
 * it on narrow windows: defaults to newest-posted first with client-side
 * recency/source filters and clear fetch-source attribution on every card.
 */
export function PostingResults(props: PostingResultsProps) {
  const { mode } = props;
  const [postings, setPostings] = useState(mode === "search" ? props.search.postings : props.postings);
  const [next, setNext] = useState(mode === "search" ? props.search.next : null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [showDismissed, setShowDismissed] = useState(false);
  const [sortBy, setSortBy] = useState<SortOrder>("recent");
  const [recencyFilter, setRecencyFilter] = useState<RecencyFilter>("all");
  const [viaFilter, setViaFilter] = useState<string>("all");

  const now = useMemo(() => new Date(props.today), [props.today]);

  const inView = ({ state }: ShownPosting) => (mode === "saved" ? state.saved : mode === "dismissed" ? state.dismissed : showDismissed || !state.dismissed);

  const baseVisible = useMemo(() => postings.filter(inView), [postings, mode, showDismissed]);

  const recencyCounts = useMemo(
    () => ({
      all: baseVisible.length,
      "24h": baseVisible.filter((p) => matchesRecencyFilter(p.postedAt, now, "24h")).length,
      "3d": baseVisible.filter((p) => matchesRecencyFilter(p.postedAt, now, "3d")).length,
      "7d": baseVisible.filter((p) => matchesRecencyFilter(p.postedAt, now, "7d")).length,
    }),
    [baseVisible, now],
  );

  const viaOptions = useMemo(() => {
    const names = new Set<string>();
    for (const p of baseVisible) {
      if (p.via.trim()) names.add(p.via.trim());
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [baseVisible]);

  const visible = useMemo(() => {
    const filtered = baseVisible.filter((p) => {
      if (!matchesRecencyFilter(p.postedAt, now, recencyFilter)) return false;
      if (viaFilter !== "all" && p.via.trim() !== viaFilter) return false;
      return true;
    });
    if (sortBy === "recent") return sortPostingsByRecency(filtered);
    if (sortBy === "score") {
      return filtered.toSorted((a, b) => (b.state.score?.score ?? -1) - (a.state.score?.score ?? -1));
    }
    return filtered;
  }, [baseVisible, now, recencyFilter, viaFilter, sortBy]);

  const hidden = mode === "search" ? postings.filter((posting) => posting.state.dismissed).length : 0;
  const [selectedKey, setSelectedKey] = useState(visible[0] ? postingKey(visible[0]) : null);
  const selected = visible.find((posting) => postingKey(posting) === selectedKey) ?? visible[0] ?? null;
  const detail = useRef<HTMLElement>(null);
  const { starting, start } = useStartApplication();
  // Postings being scored (#208), with the step under way, by postingKey.
  const [scoring, setScoring] = useState<Record<string, { jobId: string; step: string | null }>>({});

  const updateState = (key: string, change: Partial<PostingState>) =>
    setPostings((list) => list.map((posting) => (postingKey(posting) === key ? { ...posting, state: { ...posting.state, ...change } } : posting)));

  const select = (key: string, { reveal = false } = {}) => {
    setSelectedKey(key);
    if (reveal && window.matchMedia?.(NARROW).matches) detail.current?.scrollIntoView({ block: "start" });
  };

  /** Changes a posting's state; when that takes it out of the list, the next one takes its place. */
  const change = (posting: ShownPosting, state: Partial<PostingState>) => {
    const key = postingKey(posting);
    const index = visible.findIndex((entry) => postingKey(entry) === key);
    const after = visible[index + 1] ?? visible[index - 1];
    updateState(key, state);
    if (!inView({ ...posting, state: { ...posting.state, ...state } }) && after) setSelectedKey(postingKey(after));
  };

  const save = async (posting: ShownPosting) => {
    const result = toastResult(await savePostingForLater({ posting: withoutState(posting) }));
    if (!result.ok) return;
    change(posting, { saved: true, dismissed: false, postingId: result.data.postingId });
    setSelectedKey(postingKey(posting));
  };

  const unsave = async (posting: ShownPosting) => {
    const result = await unsavePosting({ source: posting.source, externalId: posting.externalId });
    if (!result.ok) return void toast(result.error);
    change(posting, { saved: false });
    // In Saved, the posting leaves the list: Undo puts it back.
    if (mode === "saved") toast("Removed from Saved.", { action: { label: "Undo", onClick: () => void save(posting) } });
    else toastResult(result);
  };

  const restore = async (posting: ShownPosting, saved: boolean) => {
    const result = toastResult(await restorePosting({ source: posting.source, externalId: posting.externalId, saved }));
    if (!result.ok) return;
    change(posting, { dismissed: false, saved });
    if (mode === "dismissed") toast("Brought back. It'll show in your searches again.");
  };

  const dismiss = async (posting: ShownPosting) => {
    const result = await dismissFoundPosting({ posting: withoutState(posting) });
    if (!result.ok) return void toast(result.error);
    change(posting, { dismissed: true, saved: false });
    toast("Dismissed. It won't show in your searches.", {
      action: {
        label: "Undo",
        onClick: () => {
          void restore(posting, result.data.wasSaved);
          setSelectedKey(postingKey(posting));
        },
      },
    });
  };

  const score = async (posting: ShownPosting) => {
    const key = postingKey(posting);
    if (scoring[key]) return;
    setScoring((current) => ({ ...current, [key]: { jobId: "", step: null } }));
    // Opened now, while the click still counts: a tab opened after waiting is blocked as a pop-up (#221).
    const chat = props.scoreInClaude ? openPendingTab() : null;
    const result = toastResult(await startScoringPosting({ posting: withoutState(posting) }));
    if (result.ok && "handoff" in result.data) {
      sendPendingTab(chat, result.data.handoff);
      setScoring((current) => without(current, key));
      toast("Scoring it in Claude. Reload this page once Claude has saved the score.");
      return;
    }
    chat?.close();
    setScoring((current) => (result.ok && "jobId" in result.data ? { ...current, [key]: { jobId: result.data.jobId, step: null } } : without(current, key)));
  };

  const scoringChanged = (key: string, job: JobView<PostingFit>) => {
    if (job.status === "DONE" || job.status === "FAILED") {
      setScoring((current) => without(current, key));
      if (job.status === "DONE" && job.result) updateState(key, { score: job.result });
      else toast(job.error ?? "The posting couldn't be scored. Try again.");
      return;
    }
    setScoring((current) => (current[key] ? { ...current, [key]: { ...current[key], step: job.step } } : current));
  };

  const showMore = async () => {
    if (props.mode !== "search" || !next || loadingMore) return;
    setLoadingMore(true);
    const result = await showMorePostings({ searchId: props.search.id });
    setLoadingMore(false);
    if (!result.ok) return void toast(result.error);
    if (!result.data.ok) return void toast(result.data.message);
    const seen = new Set(postings.map(postingKey));
    setPostings([...postings, ...result.data.postings.filter((posting) => !seen.has(postingKey(posting)))]);
    setNext(result.data.next);
  };

  const searched = props.mode === "search" ? props.search.query : null;
  const activeClientFilter = recencyFilter !== "all" || viaFilter !== "all";
  const empty =
    activeClientFilter && baseVisible.length > 0
      ? "No postings match the active freshness or source filter. Switch to All to see every result."
      : mode === "saved"
        ? "Nothing saved yet. Save a posting from your search results to keep it here."
        : mode === "dismissed"
          ? "Nothing dismissed. Postings you dismiss stay out of your searches and wait here."
          : postings.length > 0 || !searched
            ? "You've dismissed every posting here."
            : `No postings for “${searched.keywords}”${searched.place ? ` within ${searched.radiusKm} km of ${searched.place}` : ""}. Try a bigger radius or fewer words.`;

  return (
    <div className={cn(PAGE_CONTAINER_CLASS, "flex flex-col gap-4 pb-16")}>
      {Object.entries(scoring).map(([key, { jobId }]) =>
        jobId ? <ScoreWatcher key={jobId} jobId={jobId} onChange={(job) => scoringChanged(key, job)} /> : null,
      )}

      {/* Results header + flat hairline filter bar */}
      <div className={cn("flex flex-col gap-2.5", mode !== "search" && baseVisible.length === 0 && "hidden")}>
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-meta text-muted">
          <span className="font-medium text-ink">
            {props.mode === "search"
              ? `${plural(postings.length, "posting", "postings")} from ${SOURCE_INFO[props.search.source].name}${next ? ", more to come" : ""} · searched ${props.search.ranAt}`
              : mode === "saved"
                ? plural(visible.length, "saved posting", "saved postings")
                : `${plural(visible.length, "dismissed posting", "dismissed postings")}, kept out of your searches`}
          </span>
          {props.mode === "search" && (
            <button
              type="button"
              onClick={props.searching ? undefined : props.onSearchAgain}
              aria-disabled={props.searching || undefined}
              className="font-medium underline underline-offset-3 hover:text-ink aria-disabled:text-faint"
            >
              Search again
            </button>
          )}
          {hidden > 0 && (
            <button
              type="button"
              aria-pressed={showDismissed}
              onClick={() => setShowDismissed(!showDismissed)}
              className="underline-offset-3 hover:text-ink aria-pressed:text-ink aria-pressed:underline"
            >
              {hidden === 1 ? "1 dismissed posting hidden" : `${hidden} dismissed postings hidden`} · {showDismissed ? "Hide" : "Show"}
            </button>
          )}
        </p>

        {baseVisible.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-y border-line py-2.5">
            {/* Client-side recency filter controls */}
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter results by posted time">
              <span className="mr-1.5 inline-flex items-center gap-1 text-label font-medium text-muted">
                <Clock size={12} /> Posted:
              </span>
              {(
                [
                  { id: "all", label: "All", count: recencyCounts.all },
                  { id: "24h", label: "≤ 24h", count: recencyCounts["24h"] },
                  { id: "3d", label: "≤ 3 days", count: recencyCounts["3d"] },
                  { id: "7d", label: "≤ 7 days", count: recencyCounts["7d"] },
                ] as const
              ).map((chip) => {
                const active = recencyFilter === chip.id;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setRecencyFilter(chip.id)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-control px-2.5 py-1 text-xs transition-colors",
                      active
                        ? "bg-selected font-semibold text-ink"
                        : "font-medium text-muted hover:bg-hover hover:text-ink",
                    )}
                  >
                    {chip.id === "24h" && active && <span className="size-1.5 rounded-full bg-fresh" aria-hidden="true" />}
                    <span>{chip.label}</span>
                    <span className="tabular-nums opacity-70">{chip.count}</span>
                  </button>
                );
              })}
            </div>

            {/* Sort order & board filter */}
            <div className="flex flex-wrap items-center gap-3 text-meta">
              {viaOptions.length > 1 && (
                <label className="flex items-center gap-1.5 text-muted">
                  <Globe2 size={13} />
                  <span>Board</span>
                  <select
                    aria-label="Filter by source board"
                    value={viaFilter}
                    onChange={(event) => setViaFilter(event.target.value)}
                    className="rounded-control border border-line-field bg-input px-2 py-1 text-xs font-medium text-ink"
                  >
                    <option value="all">All boards</option>
                    {viaOptions.map((via) => (
                      <option key={via} value={via}>
                        {via}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <label className="flex items-center gap-1.5 text-muted">
                <ArrowUpDown size={13} />
                <span>Sort</span>
                <select
                  aria-label="Sort postings"
                  value={sortBy}
                  onChange={(event) => setSortBy(event.target.value as SortOrder)}
                  className="rounded-control border border-line-field bg-input px-2 py-1 text-xs font-medium text-ink"
                >
                  <option value="recent">Newest posted first</option>
                  <option value="relevance">Original order</option>
                  <option value="score">Highest fit score</option>
                </select>
              </label>
            </div>
          </div>
        )}
      </div>

      {/* Main 2-column fluid split: Posting list on left, sticky detail pane on right */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(360px,460px)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-3">
          {visible.length === 0 ? (
            <div className="flex flex-col items-center gap-3 rounded-card border border-line-card bg-card px-5 py-9 text-center text-sm text-muted">
              <p>{empty}</p>
              {activeClientFilter && baseVisible.length > 0 && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setRecencyFilter("all");
                    setViaFilter("all");
                  }}
                >
                  Clear filters
                </Button>
              )}
            </div>
          ) : (
            <PostingList
              postings={visible}
              selectedKey={selected ? postingKey(selected) : null}
              now={now}
              onSelect={select}
              scoring={scoring}
              onScore={(posting) => void score(posting)}
            />
          )}

          {next && (
            <Button variant="secondary" className="self-start" onClick={() => void showMore()} aria-disabled={loadingMore || undefined}>
              {loadingMore ? "Loading more…" : "Show more"}
            </Button>
          )}
        </div>

        {selected && (
          <PostingDetail
            key={postingKey(selected)}
            ref={detail}
            posting={selected}
            now={now}
            onSave={() => void save(selected)}
            onUnsave={() => void unsave(selected)}
            onDismiss={() => void dismiss(selected)}
            onRestore={() => void restore(selected, false)}
            scoring={scoring[postingKey(selected)] ?? null}
            onScore={() => void score(selected)}
          >
            {!selected.state.dismissed && (
              <StartButton starting={starting === postingKey(selected)} onClick={() => void start(withoutState(selected), postingKey(selected))} />
            )}
          </PostingDetail>
        )}
      </div>
    </div>
  );
}

/** A copy of `record` without `key`. */
function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const copy = { ...record };
  delete copy[key];
  return copy;
}

/** Follows a posting's scoring job (#208). */
function ScoreWatcher({ jobId, onChange }: { jobId: string; onChange: (job: JobView<PostingFit>) => void }) {
  useJob<PostingFit>(jobId, 0, onChange);
  return null;
}

/** "Start application →" on a posting (E14-8). */
export function StartButton({ starting, onClick }: { starting: boolean; onClick: () => void }) {
  return (
    <Button size="sm" aria-disabled={starting || undefined} onClick={starting ? undefined : onClick}>
      {starting ? "Starting…" : "Start application →"}
    </Button>
  );
}

/** The posting as the server takes it back: without where it stands. */
function withoutState(posting: ShownPosting): FoundPosting {
  const { state, ...found } = posting;
  void state;
  return found;
}

/** The Score control on an unscored posting in the list, and the room the card keeps for it. */
const pill = "inline-flex h-6 items-center rounded-control border px-2 text-xs font-medium";

function PostingList({
  postings,
  selectedKey,
  now,
  onSelect,
  scoring,
  onScore,
}: {
  postings: ShownPosting[];
  selectedKey: string | null;
  now: Date;
  onSelect: (key: string, options?: { reveal?: boolean }) => void;
  /** Postings being scored, by postingKey. */
  scoring: Record<string, unknown>;
  onScore: (posting: ShownPosting) => void;
}) {
  // Up and down move through the list, as in a mail inbox.
  const move = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-posting]")];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    const target = buttons[index + (event.key === "ArrowDown" ? 1 : -1)];
    if (!target) return;
    event.preventDefault();
    target.focus();
    onSelect(target.dataset.posting!);
  };

  return (
    <ul aria-label="Postings" className="flex flex-col gap-2" onKeyDown={move}>
      {postings.map((posting) => {
        const key = postingKey(posting);
        const current = key === selectedKey;
        const title = posting.title || "Untitled posting";
        const pillLabel = scoring[key] ? "Scoring…" : "Score";
        const ageInfo = postedAgeInfo(posting.postedAt, now);
        const ageLabel = displayPostedLabel(posting.postedAt, now);
        const fetchedName = SOURCE_INFO[posting.source].name;

        return (
          <li key={key} className={cn("group relative", posting.state.dismissed && "opacity-60")}>
            <button
              type="button"
              data-posting={key}
              aria-pressed={current}
              onClick={() => onSelect(key, { reveal: true })}
              className={cn(
                "flex w-full flex-col gap-1.5 rounded-card border p-4 text-left transition-colors group-hover:border-line-strong",
                current ? "border-line-strong bg-selected" : "border-line-card bg-card",
              )}
            >
              {/* Row 1: Strong role title + state/score */}
              <span className="flex items-start justify-between gap-3">
                <span className="text-[15px] leading-snug font-semibold text-pretty text-ink">{title}</span>
                <span className="flex shrink-0 items-center gap-1.5">
                  <StateBadges state={posting.state} />
                  {posting.state.score ? (
                    <ScoreBadge score={posting.state.score.score} size="sm" />
                  ) : (
                    <span aria-hidden className={cn(pill, "invisible")}>
                      {pillLabel}
                    </span>
                  )}
                </span>
              </span>

              {/* Row 2: Company · Place · Remote */}
              <span className="text-[13.5px] font-medium text-muted">
                {[posting.company, posting.place, posting.remote ? "Remote" : ""].filter(Boolean).join(" · ")}
              </span>

              {/* Row 3: Flat inline Posted age · via Board · Salary */}
              <span className="flex flex-wrap items-center gap-x-1 gap-y-0.5 text-xs">
                <span className={cn("inline-flex items-center gap-1.5", freshnessTextClass(ageInfo.freshness))}>
                  {ageInfo.freshness === "fresh" && <span className="size-1.5 rounded-full bg-fresh" aria-hidden="true" />}
                  {ageLabel}
                </span>
                {posting.via && (
                  <>
                    <span aria-hidden="true" className="text-faint"> · </span>
                    <span className="text-muted">via {posting.via}</span>
                  </>
                )}
                {posting.salary && (
                  <>
                    <span aria-hidden="true" className="text-faint"> · </span>
                    <span className="font-medium text-ink">{posting.salary}</span>
                  </>
                )}
              </span>

              {/* Row 4: Clean flat fetch-source footer */}
              <span className="mt-0.5 flex items-center justify-between gap-3 border-t border-line pt-2 text-[11.5px] text-muted">
                <span>
                  Fetched from <strong className="font-medium text-ink">{fetchedName}</strong>
                </span>
                <SourceAttribution source={posting.source} url={posting.url} placeholder />
              </span>
            </button>

            {/* A button can't hold another, so the Score control sits cleanly in the top-right slot reserved for it. */}
            {!posting.state.score && (
              <span className="pointer-events-none absolute inset-0 flex items-start justify-end border border-transparent p-4">
                <button
                  type="button"
                  aria-label={`${pillLabel} “${title}”`}
                  aria-disabled={scoring[key] ? true : undefined}
                  onClick={scoring[key] ? undefined : () => onScore(posting)}
                  className={cn(
                    pill,
                    "pointer-events-auto border-dashed border-line-strong bg-card text-muted hover:border-ink hover:text-ink aria-disabled:cursor-default aria-disabled:hover:border-line-strong aria-disabled:hover:text-muted motion-safe:aria-disabled:animate-pulse",
                  )}
                >
                  {pillLabel}
                </button>
              </span>
            )}
            {/* Adzuna's label is a link, so it sits cleanly in the bottom-right footer slot. */}
            {linksAttribution(posting.source) && (
              <span className="pointer-events-none absolute inset-0 flex items-end justify-end border border-transparent px-4 py-3">
                <SourceAttribution source={posting.source} url={posting.url} className="pointer-events-auto" />
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function StateBadges({ state }: { state: PostingState }) {
  const badges = [state.applicationId && "Applied", state.saved && "Saved", state.dismissed && "Dismissed"].filter(Boolean) as string[];
  if (badges.length === 0) return null;
  return (
    <span className="flex shrink-0 gap-1">
      {badges.map((badge) => (
        <span key={badge} className="rounded-[4px] bg-track px-1.5 py-0.5 text-[11px] font-medium text-ink">
          {badge}
        </span>
      ))}
    </span>
  );
}

/** A posting's score (#208): its band, why it fits, and what gives pause. */
function Fit({ fit }: { fit: PostingFit }) {
  return (
    <div className="flex items-start gap-3.5 rounded-card border border-line bg-paper px-4 py-3.5">
      <ScoreBadge score={fit.score} />
      <div className="flex min-w-0 flex-col gap-1.5 text-sm">
        <p className="font-semibold text-ink">
          {fitBand(fit.score)} · {fit.score} of 100
        </p>
        {fit.reasons.length > 0 && (
          <ul aria-label="Why it fits" className="flex list-disc flex-col gap-0.5 pl-5 text-muted">
            {fit.reasons.map((reason, index) => (
              <li key={index}>{reason}</li>
            ))}
          </ul>
        )}
        {fit.redFlags.length > 0 && (
          <div className="text-meta text-warning">
            <p className="font-semibold">Worth knowing</p>
            <ul className="flex list-disc flex-col gap-0.5 pl-5">
              {fit.redFlags.map((flag, index) => (
                <li key={index}>{flag}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

type Text = { status: "ready"; text: string } | { status: "loading" } | { status: "partial"; text: string };

/** The selected posting: its facts, where it was fetched from, what to do with it, and its whole text. */
function PostingDetail({
  ref,
  posting,
  now,
  onSave,
  onUnsave,
  onDismiss,
  onRestore,
  scoring,
  onScore,
  children,
}: {
  ref: Ref<HTMLElement>;
  posting: ShownPosting;
  now: Date;
  onSave: () => void;
  onUnsave: () => void;
  onDismiss: () => void;
  onRestore: () => void;
  /** While it's being scored (#208): the step under way. */
  scoring: { step: string | null } | null;
  onScore: () => void;
  /** More actions, before Save (E14-8). */
  children?: ReactNode;
}) {
  const headingId = useId();
  const sourcePage = arbeitsagenturPage(posting);
  // The posting as first shown; the component is keyed by it.
  const [initial] = useState(posting);
  const [text, setText] = useState<Text>(initial.complete ? { status: "ready", text: initial.description } : { status: "loading" });

  // A source that only sent the start: ask for the rest (E14-2, E14-3).
  useEffect(() => {
    if (initial.complete) return;
    let current = true;
    void loadFullText({ posting: withoutState(initial) }).then((result) => {
      if (!current) return;
      const full = result.ok ? result.data.text : null;
      setText(full ? { status: "ready", text: full } : { status: "partial", text: initial.description });
    });
    return () => {
      current = false;
    };
  }, [initial]);

  const { state } = posting;
  const ageInfo = postedAgeInfo(posting.postedAt, now);
  const ageLabel = displayPostedLabel(posting.postedAt, now);
  const fetchedName = SOURCE_INFO[posting.source].name;

  return (
    <section
      ref={ref}
      aria-labelledby={headingId}
      className="flex min-w-0 scroll-mt-[121px] flex-col gap-4 rounded-card border border-line-card bg-card p-6 max-lg:order-first max-lg:max-h-[75vh] lg:sticky lg:top-[121px] lg:max-h-[calc(100dvh-145px)]"
    >
      <div className="flex flex-col gap-2">
        <h2 id={headingId} className="font-serif text-section text-pretty text-ink">
          {posting.title || "Untitled posting"}
        </h2>

        {/* Structured Company + Location row */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          {posting.company && (
            <span className="inline-flex items-center gap-1.5 font-semibold text-ink">
              <Building2 size={14} className="text-muted" />
              {posting.company}
            </span>
          )}
          {posting.place && (
            <span className="inline-flex items-center gap-1.5 text-muted">
              <MapPin size={14} />
              {posting.place}
            </span>
          )}
        </div>

        {/* Clean flat inline metadata line: Posted time · Fetched from · Remote · Salary */}
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted">
          <span className={cn("inline-flex items-center gap-1.5", freshnessTextClass(ageInfo.freshness))}>
            {ageInfo.freshness === "fresh" && <span className="size-1.5 rounded-full bg-fresh" aria-hidden="true" />}
            Posted {ageLabel === "Today" || ageLabel === "Yesterday" || ageLabel === "Just now" ? ageLabel.toLowerCase() : ageLabel}
          </span>
          <span className="text-faint" aria-hidden="true">·</span>
          <span>
            Fetched from <strong className="font-medium text-ink">{fetchedName}</strong>
            {posting.via ? ` · via ${posting.via}` : ""}
          </span>
          {posting.remote && (
            <>
              <span className="text-faint" aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                <span className="size-1.5 rounded-full bg-personal" aria-hidden="true" />
                Remote
              </span>
            </>
          )}
          {posting.salary && (
            <>
              <span className="text-faint" aria-hidden="true">·</span>
              <span className="font-medium text-ink">{posting.salary}</span>
            </>
          )}
        </div>
      </div>

      {state.applicationId && (
        <p role="note" className="rounded-control bg-track px-3.5 py-2.5 text-meta">
          You&apos;ve applied for this.{" "}
          <Link href={`/applications/${state.applicationId}`} className="font-medium underline underline-offset-2">
            Open the application
          </Link>
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 border-y border-line py-3">
        {children}
        {state.dismissed ? (
          <Button variant="secondary" size="sm" onClick={onRestore}>
            Bring back
          </Button>
        ) : (
          <Button variant="secondary" size="sm" aria-pressed={state.saved} onClick={state.saved ? onUnsave : onSave}>
            {state.saved ? "Saved" : "Save"}
          </Button>
        )}
        {posting.url && (
          <a href={posting.url} target="_blank" rel="noopener noreferrer" className={buttonClassName("secondary", "sm")}>
            Open posting<span aria-hidden>↗</span>
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        )}
        {/* A BA posting with a link of its own still links to its ad on arbeitsagentur.de (#223). */}
        {sourcePage && sourcePage !== posting.url && (
          <a href={sourcePage} target="_blank" rel="noopener noreferrer" className={buttonClassName("secondary", "sm")}>
            On arbeitsagentur.de<span aria-hidden>↗</span>
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        )}
        <Button variant="secondary" size="sm" aria-disabled={scoring ? true : undefined} onClick={scoring ? undefined : onScore}>
          {scoring ? "Scoring…" : state.score ? "Score again" : "Score"}
        </Button>
        {!state.dismissed && (
          <Button variant="secondary" size="sm" onClick={onDismiss}>
            Dismiss
          </Button>
        )}
      </div>

      {scoring ? (
        <p role="status" className="text-meta text-muted">
          {scoring.step ?? "Starting…"}
        </p>
      ) : (
        state.score && <Fit fit={state.score} />
      )}

      {/* Only the text scrolls, so the title and actions stay in view; focusable, so it scrolls from the keyboard too. */}
      <div tabIndex={0} role="region" aria-label="Posting text" className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pt-1">
        {text.status === "loading" ? (
          <p role="status" className="text-sm text-muted">
            Getting the whole posting…
          </p>
        ) : (
          <>
            {text.status === "partial" && (
              <p className="mb-3 rounded-control bg-warning-surface px-3.5 py-2.5 text-meta text-warning">
                This is only the start of the posting. When you start an application, you can paste the rest from the posting&apos;s page.
              </p>
            )}
            <div className="text-[14.5px] leading-[1.65] whitespace-pre-line text-document">{text.text || "The source didn't send a description."}</div>
          </>
        )}
      </div>
      {/* As the source's terms ask (E14-2, E14-3). */}
      <SourceAttribution source={posting.source} url={posting.url} className="self-start" />
    </section>
  );
}
