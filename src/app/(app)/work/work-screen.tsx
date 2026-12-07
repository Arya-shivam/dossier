"use client";

import { ChevronDown, ChevronUp, CircleDot, GitCommitHorizontal, GitPullRequest } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState, useTransition, type ReactNode } from "react";

import { PageContainer, PageHeader } from "@/components/page-header";
import { SyncRangePicker } from "@/components/sync-range-picker";
import { toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { WorkArea } from "@/generated/prisma/enums";
import { cn } from "@/lib/cn";
import { syncGitHubWorkAction, updateGitHubRepoConfigAction } from "@/lib/daily-briefing/actions";
import type { RepoActivity } from "@/lib/github/sync";
import type { SyncRangeInput } from "@/lib/sync-range";

type AccountView = {
  id: string;
  username: string;
  defaultArea: WorkArea;
  lastSyncAt: string | null;
  syncProblem: string | null;
  repos: { id: string; fullName: string; area: WorkArea; pinned: boolean; nextStep: string }[];
};

type WorkDigestView = {
  day: string;
  summary: string;
  generatedAt: string;
  officeHighlights: string[];
  personalHighlights: string[];
  attentionItems: string[];
  repos: RepoActivity[];
  officeCommits: number;
  personalCommits: number;
  openPrs: number;
  openIssues: number;
};

type AreaFilter = "split" | "office" | "personal";

export function WorkScreen({ accounts, digest, overview }: { accounts: AccountView[]; digest: WorkDigestView | null; overview?: ReactNode }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialArea = searchParams.get("area");
  const [view, setView] = useState<AreaFilter>(
    initialArea === "office" || initialArea === "personal" ? initialArea : "split",
  );
  const [busy, startBusy] = useTransition();
  const [syncRange, setSyncRange] = useState<SyncRangeInput>({ preset: "7d" });
  const [expandedRepos, setExpandedRepos] = useState<Record<string, boolean>>({});
  const [notes, setNotes] = useState<Record<string, string>>(() =>
    Object.fromEntries(accounts.flatMap((a) => a.repos.map((r) => [r.id, r.nextStep]))),
  );

  const syncNow = () =>
    startBusy(async () => {
      toastResult(await syncGitHubWorkAction({ range: syncRange }));
      router.refresh();
    });

  const updateRepo = (id: string, patch: { area?: WorkArea; pinned?: boolean; nextStep?: string }) =>
    startBusy(async () => {
      if (toastResult(await updateGitHubRepoConfigAction({ id, ...patch })).ok) router.refresh();
    });

  const allRepos = useMemo(
    () => accounts.flatMap((a) => a.repos.map((r) => ({ ...r, username: a.username }))),
    [accounts],
  );

  const officeRepos = useMemo(
    () => (digest?.repos ?? []).filter((r) => r.area === WorkArea.OFFICE),
    [digest],
  );
  const personalRepos = useMemo(
    () => (digest?.repos ?? []).filter((r) => r.area === WorkArea.PERSONAL),
    [digest],
  );

  const visibleManagedRepos = useMemo(() => {
    if (view === "office") return allRepos.filter((r) => r.area === WorkArea.OFFICE);
    if (view === "personal") return allRepos.filter((r) => r.area === WorkArea.PERSONAL);
    return allRepos;
  }, [allRepos, view]);

  const toggleExpand = (key: string) =>
    setExpandedRepos((prev) => ({ ...prev, [key]: !prev[key] }));

  return (
    <PageHeader
      title="Work"
      description={digest ? `${digest.officeCommits} office and ${digest.personalCommits} personal commits · ${digest.openPrs} open PRs · ${digest.openIssues} open issues` : "Office and personal GitHub activity, side by side."}
      actions={
        accounts.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <SyncRangePicker
              value={syncRange}
              onChange={setSyncRange}
              disabled={busy}
              ariaLabel="GitHub sync range"
            />
            <Link href="/settings?section=github" className={buttonClassName("secondary", "md")}>
              Accounts ({accounts.length})
            </Link>
            <Button variant="primary" onClick={syncNow} disabled={busy}>
              {busy ? "Syncing…" : "Sync GitHub"}
            </Button>
          </div>
        ) : undefined
      }
    >
      {overview}

      <PageContainer>
        {accounts.length === 0 ? (
          <Card className="flex flex-col items-start gap-3">
            <h2 className="text-section text-ink">Connect your GitHub accounts</h2>
            <p className="max-w-[640px] text-sm leading-relaxed text-muted">
              Add your office and personal accounts. Each night Almanac sums up their commits, pull requests and issues.
            </p>
            <Link href="/settings?section=github" className={buttonClassName("primary", "md", "hover:text-on-primary")}>
              Connect GitHub accounts
            </Link>
          </Card>
        ) : (
          <>
            {/* Flat underline view tabs */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line">
              <div role="tablist" aria-label="Work area view" className="-mb-px flex items-center gap-6">
                {(
                  [
                    { id: "split", label: "Split View", count: digest?.repos.length ?? 0 },
                    { id: "office", label: "Office / HK", count: officeRepos.length },
                    { id: "personal", label: "Personal", count: personalRepos.length },
                  ] as const
                ).map((item) => {
                  const active = view === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setView(item.id)}
                      className={cn(
                        "flex items-center gap-2 border-b-2 pb-3 text-sm font-medium motion-safe:transition-[color,border-color] motion-safe:duration-200",
                        active ? "border-ink text-ink" : "border-transparent text-muted hover:text-ink",
                      )}
                    >
                      {item.id === "office" && <span className="size-1.5 rounded-full bg-office" />}
                      {item.id === "personal" && <span className="size-1.5 rounded-full bg-personal" />}
                      <span>{item.label}</span>
                      <span className="text-xs text-muted tabular-nums">{item.count}</span>
                    </button>
                  );
                })}
              </div>
              <p className="pb-3 text-meta text-muted">
                {digest ? `Last 7 days · Synced ${digest.day}` : "Click Sync GitHub to generate your first summary."}
              </p>
            </div>

            {/* Unified flat KPI bar */}
            {digest && (
              <div className="grid grid-cols-2 divide-y divide-line overflow-hidden rounded-panel border border-line-card bg-card sm:grid-cols-4 sm:divide-x sm:divide-y-0">
                <StatCell label="Office commits (7d)" value={digest.officeCommits} accentClass="bg-office" />
                <StatCell label="Personal commits (7d)" value={digest.personalCommits} accentClass="bg-personal" />
                <StatCell label="Open pull requests" value={digest.openPrs} accentClass="bg-ink/35" />
                <StatCell label="Open issues" value={digest.openIssues} accentClass="bg-ink/35" />
              </div>
            )}

            {/* Flat Weekly Summary */}
            {digest && (
              <Card className="flex flex-col gap-3 p-5">
                <div className="flex items-baseline justify-between gap-2">
                  <h2 className="text-card text-ink">Weekly Summary</h2>
                  <span className="text-meta text-muted">{accounts.length} connected account{accounts.length === 1 ? "" : "s"}</span>
                </div>
                <p className="max-w-[920px] text-sm leading-relaxed text-ink">{digest.summary}</p>
                {digest.attentionItems.length > 0 && (
                  <div className="flex flex-col gap-2 border-t border-line pt-3">
                    <h3 className="text-label font-semibold text-muted">Needs attention</h3>
                    <ul className="grid gap-1.5 sm:grid-cols-2">
                      {digest.attentionItems.map((item, idx) => (
                        <li key={idx} className="flex items-start gap-2 text-sm text-ink">
                          <span className="mt-2 size-1.5 shrink-0 rounded-full bg-warning" />
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </Card>
            )}

            {/* Segregated Office vs Personal Sections (flat clean headers, no colored banner boxes) */}
            {digest && (
              <div className={cn("grid grid-cols-1 gap-6", view === "split" && "lg:grid-cols-2")}>
                {(view === "split" || view === "office") && (
                  <section aria-label="Office and Internship repositories" className="flex flex-col gap-3.5">
                    <div className="flex items-baseline justify-between border-b border-line pb-2.5">
                      <div className="flex items-center gap-2">
                        <span className="size-2 rounded-full bg-office" />
                        <h2 className="text-card text-ink">Office / Internship (HK)</h2>
                      </div>
                      <span className="text-meta text-muted tabular-nums">
                        {digest.officeCommits} commits · {officeRepos.length} active {officeRepos.length === 1 ? "repo" : "repos"}
                      </span>
                    </div>

                    {digest.officeHighlights.length > 0 && (
                      <Card className="flex flex-col gap-2 p-5">
                        <h3 className="text-label font-semibold text-muted">Key highlights</h3>
                        <ul className="flex flex-col gap-1.5 text-sm leading-snug text-ink">
                          {digest.officeHighlights.map((item, idx) => (
                            <li key={idx} className="flex items-start gap-2.5">
                              <span className="mt-2 size-1 shrink-0 rounded-full bg-office" />
                              <span>{item}</span>
                            </li>
                          ))}
                        </ul>
                      </Card>
                    )}

                    {officeRepos.length === 0 ? (
                      <Card className="p-5 text-sm text-muted">No Office repository activity in the last 7 days.</Card>
                    ) : (
                      <div className="flex flex-col gap-3">
                        {officeRepos.map((repo) => {
                          const key = `${repo.accountId}:${repo.fullName}`;
                          return (
                            <RepoCard
                              key={key}
                              repo={repo}
                              expanded={Boolean(expandedRepos[key])}
                              onToggle={() => toggleExpand(key)}
                            />
                          );
                        })}
                      </div>
                    )}
                  </section>
                )}

                {(view === "split" || view === "personal") && (
                  <section aria-label="Personal repositories" className="flex flex-col gap-3.5">
                    <div className="flex items-baseline justify-between border-b border-line pb-2.5">
                      <div className="flex items-center gap-2">
                        <span className="size-2 rounded-full bg-personal" />
                        <h2 className="text-card text-ink">Personal Projects</h2>
                      </div>
                      <span className="text-meta text-muted tabular-nums">
                        {digest.personalCommits} commits · {personalRepos.length} active {personalRepos.length === 1 ? "repo" : "repos"}
                      </span>
                    </div>

                    {digest.personalHighlights.length > 0 && (
                      <Card className="flex flex-col gap-2 p-5">
                        <h3 className="text-label font-semibold text-muted">Key highlights</h3>
                        <ul className="flex flex-col gap-1.5 text-sm leading-snug text-ink">
                          {digest.personalHighlights.map((item, idx) => (
                            <li key={idx} className="flex items-start gap-2.5">
                              <span className="mt-2 size-1 shrink-0 rounded-full bg-personal" />
                              <span>{item}</span>
                            </li>
                          ))}
                        </ul>
                      </Card>
                    )}

                    {personalRepos.length === 0 ? (
                      <Card className="p-5 text-sm text-muted">No Personal repository activity in the last 7 days.</Card>
                    ) : (
                      <div className="flex flex-col gap-3">
                        {personalRepos.map((repo) => {
                          const key = `${repo.accountId}:${repo.fullName}`;
                          return (
                            <RepoCard
                              key={key}
                              repo={repo}
                              expanded={Boolean(expandedRepos[key])}
                              onToggle={() => toggleExpand(key)}
                            />
                          );
                        })}
                      </div>
                    )}
                  </section>
                )}
              </div>
            )}

            {/* Repo Classification & Manual Next-Step Notes */}
            {visibleManagedRepos.length > 0 && (
              <Card className="flex flex-col gap-4 p-5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <h2 className="text-card text-ink">Repositories &amp; Next Steps</h2>
                    <p className="text-meta text-muted">Tag each repo as Office (HK) or Personal, pin active ones, and keep quick reminders.</p>
                  </div>
                  <span className="text-meta text-muted tabular-nums">{visibleManagedRepos.length} repositories</span>
                </div>
                <ul className="flex flex-col divide-y divide-line">
                  {visibleManagedRepos.map((repo) => (
                    <li key={repo.id} className="flex flex-wrap items-center gap-3 py-3">
                      <div className="min-w-[220px] flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className={cn(
                              "size-1.5 shrink-0 rounded-full",
                              repo.area === WorkArea.OFFICE ? "bg-office" : "bg-personal",
                            )}
                          />
                          <span className="text-field font-semibold text-ink">{repo.fullName}</span>
                        </div>
                        <div className="pl-3.5 text-meta text-muted">@{repo.username}</div>
                      </div>
                      <Select
                        aria-label={`Area for ${repo.fullName}`}
                        className="w-36"
                        value={repo.area}
                        onChange={(event) => updateRepo(repo.id, { area: event.target.value as WorkArea })}
                      >
                        <option value={WorkArea.PERSONAL}>Personal</option>
                        <option value={WorkArea.OFFICE}>Office (HK)</option>
                      </Select>
                      <Button
                        variant={repo.pinned ? "primary" : "secondary"}
                        size="sm"
                        onClick={() => updateRepo(repo.id, { pinned: !repo.pinned })}
                        disabled={busy}
                      >
                        {repo.pinned ? "Pinned" : "Pin"}
                      </Button>
                      <Input
                        aria-label={`Next step for ${repo.fullName}`}
                        placeholder="Manual next step…"
                        className="min-w-[240px] flex-[1.5]"
                        value={notes[repo.id] ?? ""}
                        onChange={(event) => setNotes({ ...notes, [repo.id]: event.target.value })}
                        onBlur={() => {
                          const val = (notes[repo.id] ?? "").trim();
                          if (val !== repo.nextStep) updateRepo(repo.id, { nextStep: val });
                        }}
                      />
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </>
        )}
      </PageContainer>
    </PageHeader>
  );
}

function StatCell({ label, value, accentClass }: { label: string; value: number; accentClass: string }) {
  return (
    <div className="flex flex-col gap-1 px-5 py-4">
      <span className="flex items-center gap-2 text-label font-medium text-muted">
        <span className={cn("size-1.5 rounded-full", accentClass)} />
        {label}
      </span>
      <span className="text-[26px] leading-tight font-semibold tracking-[-0.02em] text-ink tabular-nums">{value}</span>
    </div>
  );
}

function RepoCard({
  repo,
  expanded,
  onToggle,
}: {
  repo: RepoActivity;
  expanded: boolean;
  onToggle: () => void;
}) {
  const isOffice = repo.area === WorkArea.OFFICE;
  const shownCommits = expanded ? repo.commits : repo.commits.slice(0, 4);

  return (
    <Card className="flex flex-col gap-3 p-5">
      <div className="flex items-baseline justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-field font-semibold text-ink">{repo.fullName}</h3>
          <p className="text-meta text-muted">
            @{repo.username} · <span className="font-medium text-ink tabular-nums">{repo.commits.length}</span>{" "}
            {repo.commits.length === 1 ? "commit" : "commits"} (7d)
          </p>
        </div>
        <span className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-muted">
          <span className={cn("size-1.5 rounded-full", isOffice ? "bg-office" : "bg-personal")} />
          {isOffice ? "Office" : "Personal"}
        </span>
      </div>

      {shownCommits.length > 0 && (
        <ul className="flex flex-col gap-1.5 border-t border-line pt-2.5 text-meta">
          {shownCommits.map((c) => (
            <li key={c.sha} className="flex items-baseline gap-2">
              <GitCommitHorizontal size={12} className="mt-0.5 shrink-0 text-muted" />
              <a href={c.url} target="_blank" rel="noreferrer" className="shrink-0 font-mono text-xs text-muted hover:text-ink hover:underline">
                {c.sha}
              </a>
              <span className="min-w-0 flex-1 truncate text-ink">{c.message}</span>
              {c.date && (
                <span className="shrink-0 text-[11px] text-muted tabular-nums">
                  {new Date(c.date).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {repo.commits.length > 4 && (
        <button
          type="button"
          onClick={onToggle}
          className="inline-flex items-center gap-1 self-start text-meta font-medium text-muted hover:text-ink"
        >
          {expanded ? (
            <>
              <ChevronUp size={13} /> Show fewer commits
            </>
          ) : (
            <>
              <ChevronDown size={13} /> Show all {repo.commits.length} commits
            </>
          )}
        </button>
      )}

      {(repo.openPrs.length > 0 || repo.openIssues.length > 0) && (
        <div className="flex flex-col gap-1.5 border-t border-line pt-2.5 text-meta">
          {repo.openPrs.map((pr) => (
            <a key={pr.number} href={pr.url} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 truncate font-medium text-ink hover:underline">
              <GitPullRequest size={13} className="shrink-0 text-muted" />
              <span className="truncate">PR #{pr.number}: {pr.title}</span>
            </a>
          ))}
          {repo.openIssues.map((issue) => (
            <a key={issue.number} href={issue.url} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 truncate text-muted hover:text-ink hover:underline">
              <CircleDot size={13} className="shrink-0 text-muted" />
              <span className="truncate">Issue #{issue.number}: {issue.title}</span>
            </a>
          ))}
        </div>
      )}
    </Card>
  );
}
