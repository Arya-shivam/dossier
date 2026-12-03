import "server-only";

import { z } from "zod";

import { DigestKind, WorkArea } from "@/generated/prisma/enums";
import { getAiProvider } from "@/lib/ai";
import { isAiConfigured } from "@/lib/ai/config";
import { dayOf } from "@/lib/calendar-view";
import { logServerError } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import { resolveSyncWindow, type SyncRangeInput } from "@/lib/sync-range";
import { lastKnownTimeZone } from "@/lib/time-zone";

import { decryptGitHubToken } from "./oauth";

export type RepoActivity = {
  accountId: string;
  username: string;
  fullName: string;
  area: WorkArea;
  commits: { sha: string; message: string; date: string; url: string }[];
  openPrs: { number: number; title: string; url: string; updatedAt: string }[];
  openIssues: { number: number; title: string; url: string; updatedAt: string }[];
  nextStep: string;
  pinned: boolean;
};

export type WorkSyncResult = {
  accounts: number;
  commits: number;
  openPrs: number;
  openIssues: number;
};

async function ghFetch<T>(token: string, path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`https://api.github.com${path}`, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "user-agent": "dossier-local",
    },
    signal: signal ?? AbortSignal.timeout(20_000),
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`GitHub API ${path} failed (HTTP ${response.status})`);
  }
  return (await response.json()) as T;
}

type GhRepo = {
  full_name: string;
  pushed_at: string | null;
  html_url: string;
  private: boolean;
  default_branch?: string;
  owner?: { login?: string };
  open_issues_count: number;
};
type GhCommit = {
  sha: string;
  html_url: string;
  author?: { login?: string } | null;
  committer?: { login?: string } | null;
  commit: { message: string; author?: { date?: string; name?: string; email?: string } };
};
type GhBranch = { name: string; commit: { sha: string } };
type GhEvent = {
  type: string;
  created_at: string;
  repo?: { name: string };
  payload?: {
    ref?: string;
    ref_type?: string;
    head?: string;
    before?: string;
    commits?: { sha: string; message: string }[];
  };
};
type GhCommitSearchItem = {
  sha: string;
  html_url: string;
  repository?: { full_name: string };
  commit: { message: string; author?: { date?: string }; committer?: { date?: string } };
};
type GhSearchItem = { number: number; title: string; html_url: string; updated_at: string; repository_url: string; pull_request?: unknown };

const aiSummarySchema = z.object({
  summary: z.string(),
  officeHighlights: z.array(z.string()),
  personalHighlights: z.array(z.string()),
  attentionItems: z.array(z.string()),
});

/** Auto-detects Office vs Personal for untagged repos (HK folder/repo convention + account default). */
function inferArea(fullName: string, defaultArea: WorkArea): WorkArea {
  if (defaultArea === WorkArea.OFFICE) return WorkArea.OFFICE;
  const repoPart = fullName.split("/").pop() ?? fullName;
  if (/^hk($|[-_])/i.test(repoPart)) return WorkArea.OFFICE;
  return defaultArea;
}

/**
 * Extracts recently active branches and pushed head SHAs from a user's GitHub Events feed.
 * Handles both `PushEvent` (where private/org repos often omit `payload.commits` and only send
 * `ref` + `head`) and `CreateEvent` (newly created feature branches).
 */
export function collectEventBranchesAndHeads(
  events: readonly GhEvent[],
  sinceIso: string,
  untilIso?: string,
): {
  branchesByRepo: Map<string, Set<string>>;
  pushedHeadsByRepo: Map<string, Set<string>>;
} {
  const branchesByRepo = new Map<string, Set<string>>();
  const pushedHeadsByRepo = new Map<string, Set<string>>();

  const addBranch = (repoName: string, ref: string | undefined) => {
    const branch = ref?.replace(/^refs\/heads\//, "").trim();
    if (!branch) return;
    const key = repoName.toLowerCase();
    const set = branchesByRepo.get(key) ?? new Set<string>();
    set.add(branch);
    branchesByRepo.set(key, set);
  };

  for (const ev of events) {
    if (ev.created_at < sinceIso || (untilIso && ev.created_at > untilIso) || !ev.repo?.name) continue;
    const fullName = ev.repo.name;
    if (ev.type === "PushEvent") {
      addBranch(fullName, ev.payload?.ref);
      const head = ev.payload?.head?.trim();
      if (head) {
        const key = fullName.toLowerCase();
        const heads = pushedHeadsByRepo.get(key) ?? new Set<string>();
        heads.add(head.toLowerCase());
        pushedHeadsByRepo.set(key, heads);
      }
    } else if (ev.type === "CreateEvent" && ev.payload?.ref_type === "branch") {
      addBranch(fullName, ev.payload?.ref);
    }
  }

  return { branchesByRepo, pushedHeadsByRepo };
}

/**
 * Decides whether a commit belongs to the developer syncing `accountUsername`.
 * Supports multi-account workflows where someone pushes with an office GitHub account
 * (e.g. `@iamaryaHK`) while their local `git config user.email` resolves to their personal
 * GitHub handle (e.g. `@Arya-shivam`).
 */
export function isCommitAttributedToAccount(
  commit: GhCommit,
  {
    knownLogins,
    knownEmails,
    pushedHeads,
    isOwnedByAccount,
  }: {
    knownLogins: ReadonlySet<string>;
    knownEmails: ReadonlySet<string>;
    pushedHeads: ReadonlySet<string>;
    isOwnedByAccount: boolean;
  },
): boolean {
  const authorLogin = commit.author?.login?.toLowerCase();
  const committerLogin = commit.committer?.login?.toLowerCase();
  const authorEmail = commit.commit.author?.email?.trim().toLowerCase();
  const shaLower = commit.sha.toLowerCase();

  if (pushedHeads.has(shaLower)) return true;
  if (authorLogin && knownLogins.has(authorLogin)) return true;
  if (committerLogin && knownLogins.has(committerLogin)) return true;
  if (authorEmail && knownEmails.has(authorEmail)) return true;
  if (isOwnedByAccount && !authorLogin) return true;
  return false;
}

const LOOKBACK_DAYS = 7;

/**
 * Syncs commits over the selected range (default 7 days; across default AND feature branches via PushEvents,
 * CreateEvents, open PR commits, commit search, and repo branches), open PRs, and open issues
 * across all connected GitHub accounts, splits them into OFFICE vs PERSONAL, and generates
 * today's WORK DailyDigest.
 */
export async function syncGitHubWork({
  signal,
  range,
}: {
  signal?: AbortSignal;
  range?: SyncRangeInput;
} = {}): Promise<WorkSyncResult> {
  const accounts = await prisma.gitHubAccount.findMany({
    include: { repos: true },
    orderBy: { createdAt: "asc" },
  });
  if (accounts.length === 0) return { accounts: 0, commits: 0, openPrs: 0, openIssues: 0 };

  const window = resolveSyncWindow(range, { defaultDays: LOOKBACK_DAYS, maxDays: 90 });
  const sinceIso = window.sinceIso;
  const untilIso = window.hasUpperBound ? window.untilIso : undefined;
  const sinceDay = window.sinceDay;
  const untilDay = window.untilDay;
  const commitDateFilter = window.hasUpperBound
    ? `committer-date:${sinceDay}..${untilDay}`
    : `committer-date:>=${sinceDay}`;
  const allConnectedUsernames = new Set(accounts.map((a) => a.username.toLowerCase()));
  const activities: RepoActivity[] = [];
  let totalCommits = 0;
  let totalPrs = 0;
  let totalIssues = 0;

  for (const account of accounts) {
    if (signal?.aborted) break;
    try {
      const token = decryptGitHubToken(account.accessTokenEnc);
      const userLower = account.username.toLowerCase();
      const knownLogins = new Set<string>(allConnectedUsernames);
      const knownEmails = new Set<string>();
      const repoConfigMap = new Map(account.repos.map((r) => [r.fullName.toLowerCase(), r]));

      // 1. Fetch recently pushed repos, user events (catches ALL feature branches!),
      //    commit search, open PRs, and open issues in parallel.
      const [repos, events, searchedCommits, prsRes, issuesRes] = await Promise.all([
        ghFetch<GhRepo[]>(
          token,
          "/user/repos?sort=pushed&direction=desc&per_page=30&affiliation=owner,collaborator,organization_member",
          signal,
        ),
        ghFetch<GhEvent[]>(token, `/users/${encodeURIComponent(account.username)}/events?per_page=100`, signal).catch(() => []),
        ghFetch<{ items: GhCommitSearchItem[] }>(
          token,
          `/search/commits?q=${encodeURIComponent(`author:${account.username} ${commitDateFilter}`)}&sort=committer-date&order=desc&per_page=100`,
          signal,
        ).catch(() => ({ items: [] })),
        ghFetch<{ items: GhSearchItem[] }>(
          token,
          `/search/issues?q=${encodeURIComponent(`is:pr is:open author:${account.username}`)}&per_page=25`,
          signal,
        ).catch(() => ({ items: [] })),
        ghFetch<{ items: GhSearchItem[] }>(
          token,
          `/search/issues?q=${encodeURIComponent(`is:issue is:open assignee:${account.username}`)}&per_page=25`,
          signal,
        ).catch(() => ({ items: [] })),
      ]);

      const activeRepos = repos.filter((r) => r.pushed_at && r.pushed_at >= sinceIso).slice(0, 20);

      const repoMap = new Map<string, RepoActivity>();
      const commitSeenByRepo = new Map<string, Set<string>>();
      const ensureRepo = (fullName: string) => {
        const key = fullName.toLowerCase();
        let entry = repoMap.get(key);
        if (!entry) {
          const cfg = repoConfigMap.get(key);
          entry = {
            accountId: account.id,
            username: account.username,
            fullName,
            area: cfg?.area ?? inferArea(fullName, account.defaultArea),
            commits: [],
            openPrs: [],
            openIssues: [],
            nextStep: cfg?.nextStep ?? "",
            pinned: cfg?.pinned ?? false,
          };
          repoMap.set(key, entry);
          commitSeenByRepo.set(key, new Set());
        }
        return entry;
      };

      const addCommit = (fullName: string, commit: { sha: string; message: string; date: string; url: string }) => {
        const shortSha = commit.sha.slice(0, 7);
        if (!shortSha) return;
        const entry = ensureRepo(fullName);
        const seen = commitSeenByRepo.get(fullName.toLowerCase())!;
        if (seen.has(shortSha)) return;
        seen.add(shortSha);
        entry.commits.push({
          sha: shortSha,
          message: commit.message.split(/\r?\n/)[0].slice(0, 140),
          date: commit.date,
          url: commit.url,
        });
        totalCommits++;
      };

      const learnAuthorIdentity = (commit: GhCommit) => {
        const login = commit.author?.login?.toLowerCase();
        if (login) knownLogins.add(login);
        const email = commit.commit.author?.email?.trim().toLowerCase();
        if (email && !email.endsWith("users.noreply.github.com")) knownEmails.add(email);
      };

      const repoNameFromUrl = (repositoryUrl: string) => {
        const idx = repositoryUrl.indexOf("/repos/");
        return idx >= 0 ? repositoryUrl.slice(idx + 7) : repositoryUrl;
      };

      // A. Collect branches, pushed head SHAs, and inline commits from PushEvents + CreateEvents
      const { branchesByRepo: pushedBranchesByRepo, pushedHeadsByRepo } = collectEventBranchesAndHeads(events, sinceIso, untilIso);

      for (const ev of events) {
        if (ev.type !== "PushEvent" || ev.created_at < sinceIso || (untilIso && ev.created_at > untilIso) || !ev.repo?.name) continue;
        const fullName = ev.repo.name;
        for (const c of ev.payload?.commits ?? []) {
          addCommit(fullName, {
            sha: c.sha,
            message: c.message,
            date: ev.created_at,
            url: `https://github.com/${fullName}/commit/${c.sha}`,
          });
        }
      }

      // B. Collect open PRs & their recent commits (directly captures feature-branch commits even when
      //    pushed with a work account while authored under a personal git email!)
      for (const pr of prsRes.items) {
        const fullName = repoNameFromUrl(pr.repository_url);
        const entry = ensureRepo(fullName);
        entry.openPrs.push({ number: pr.number, title: pr.title, url: pr.html_url, updatedAt: pr.updated_at });
        totalPrs++;

        if (!signal?.aborted) {
          const prCommits = await ghFetch<GhCommit[]>(token, `/repos/${fullName}/pulls/${pr.number}/commits?per_page=30`, signal).catch(() => []);
          for (const c of prCommits) {
            learnAuthorIdentity(c);
            const date = c.commit.author?.date ?? "";
            if (date && (date < sinceIso || (untilIso && date > untilIso))) continue;
            addCommit(fullName, {
              sha: c.sha,
              message: c.commit.message,
              date,
              url: c.html_url,
            });
          }
        }
      }

      // C. Collect commits from GitHub Commit Search (covers repos/branches indexed by author)
      for (const item of searchedCommits.items) {
        const fullName = item.repository?.full_name;
        if (!fullName) continue;
        addCommit(fullName, {
          sha: item.sha,
          message: item.commit.message,
          date: item.commit.author?.date ?? item.commit.committer?.date ?? "",
          url: item.html_url,
        });
      }

      // D. Collect commits from recently pushed repos (default branch + pushed/created feature branches)
      //    Catches private/org repos (where PushEvents omit payload.commits) and cross-account local git emails.
      for (const repo of activeRepos) {
        if (signal?.aborted) break;
        const repoKey = repo.full_name.toLowerCase();
        const isOwnedByAccount = repo.owner?.login?.toLowerCase() === userLower;
        const pushedHeads = pushedHeadsByRepo.get(repoKey) ?? new Set<string>();
        const branchSet = new Set<string>();
        for (const b of pushedBranchesByRepo.get(repoKey) ?? []) branchSet.add(b);
        if (repo.default_branch) branchSet.add(repo.default_branch);

        // If we haven't discovered feature branches from events yet, inspect a few repo branches too
        if (branchSet.size <= 1) {
          const branches = await ghFetch<GhBranch[]>(token, `/repos/${repo.full_name}/branches?per_page=8`, signal).catch(() => []);
          for (const b of branches.slice(0, 5)) branchSet.add(b.name);
        }

        // First pass: fetch commits per branch and learn local author identity from any commit SHA this account pushed.
        const branchCommits: GhCommit[] = [];
        const untilParam = untilIso ? `&until=${encodeURIComponent(untilIso)}` : "";
        for (const branch of Array.from(branchSet).slice(0, 6)) {
          if (signal?.aborted) break;
          const commits = await ghFetch<GhCommit[]>(
            token,
            `/repos/${repo.full_name}/commits?sha=${encodeURIComponent(branch)}&since=${encodeURIComponent(sinceIso)}${untilParam}&per_page=30`,
            signal,
          ).catch(() => []);
          for (const c of commits) {
            if (pushedHeads.has(c.sha.toLowerCase())) learnAuthorIdentity(c);
            branchCommits.push(c);
          }
        }

        for (const c of branchCommits) {
          if (!isCommitAttributedToAccount(c, { knownLogins, knownEmails, pushedHeads, isOwnedByAccount })) continue;
          addCommit(repo.full_name, {
            sha: c.sha,
            message: c.commit.message,
            date: c.commit.author?.date ?? "",
            url: c.html_url,
          });
        }
      }

      // Sort commits newest-first inside each repo
      for (const entry of repoMap.values()) {
        entry.commits.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
      }

      for (const issue of issuesRes.items) {
        const entry = ensureRepo(repoNameFromUrl(issue.repository_url));
        entry.openIssues.push({ number: issue.number, title: issue.title, url: issue.html_url, updatedAt: issue.updated_at });
        totalIssues++;
      }

      // Ensure pinned repos show up even if quiet this week
      for (const cfg of account.repos) {
        if (cfg.pinned || cfg.nextStep.trim()) ensureRepo(cfg.fullName);
      }

      // Upsert discovered repos so users can easily toggle Office/Personal on /work
      for (const entry of repoMap.values()) {
        await prisma.gitHubRepoConfig.upsert({
          where: { githubAccountId_fullName: { githubAccountId: account.id, fullName: entry.fullName } },
          create: { githubAccountId: account.id, fullName: entry.fullName, area: entry.area },
          update: {},
        });
        activities.push(entry);
      }

      await prisma.gitHubAccount.update({
        where: { id: account.id },
        data: { lastSyncAt: new Date(), syncProblem: null },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "GitHub sync failed.";
      logServerError(`github sync (${account.username})`, error);
      await prisma.gitHubAccount.update({ where: { id: account.id }, data: { syncProblem: message } }).catch(() => {});
    }
  }

  // Sort repos by most recent activity / commit count
  activities.sort((a, b) => b.commits.length + b.openPrs.length - (a.commits.length + a.openPrs.length));

  await buildWorkDigest(
    activities,
    { accounts: accounts.length, commits: totalCommits, openPrs: totalPrs, openIssues: totalIssues },
    window.label,
    signal,
  );
  return { accounts: accounts.length, commits: totalCommits, openPrs: totalPrs, openIssues: totalIssues };
}

async function buildWorkDigest(
  activities: RepoActivity[],
  counts: WorkSyncResult,
  windowLabel: string,
  signal?: AbortSignal,
): Promise<void> {
  const timeZone = await lastKnownTimeZone();
  const today = dayOf(new Date(), timeZone);
  const office = activities.filter((a) => a.area === WorkArea.OFFICE);
  const personal = activities.filter((a) => a.area === WorkArea.PERSONAL);

  const officeCommits = office.reduce((sum, r) => sum + r.commits.length, 0);
  const personalCommits = personal.reduce((sum, r) => sum + r.commits.length, 0);

  let summary =
    counts.commits > 0 || counts.openPrs > 0 || counts.openIssues > 0
      ? `Synced (${windowLabel}): ${officeCommits} office commits, ${personalCommits} personal commits, ${counts.openPrs} open PRs, and ${counts.openIssues} open issues across ${counts.accounts} GitHub ${counts.accounts === 1 ? "account" : "accounts"}.`
      : `No GitHub commits, open PRs, or assigned issues found (${windowLabel}).`;

  let officeHighlights = office.map((r) => `${r.fullName}: ${r.commits.length} commits${r.openPrs.length ? `, ${r.openPrs.length} open PRs` : ""}${r.commits[0] ? ` — latest: ${r.commits[0].message}` : ""}`);
  let personalHighlights = personal.map((r) => `${r.fullName}: ${r.commits.length} commits${r.openPrs.length ? `, ${r.openPrs.length} open PRs` : ""}${r.commits[0] ? ` — latest: ${r.commits[0].message}` : ""}`);
  let attentionItems = activities
    .flatMap((r) => [
      ...r.openPrs.map((pr) => `[${r.area === WorkArea.OFFICE ? "Office" : "Personal"}] PR #${pr.number} in ${r.fullName}: ${pr.title}`),
      ...r.openIssues.map((i) => `[${r.area === WorkArea.OFFICE ? "Office" : "Personal"}] Issue #${i.number} in ${r.fullName}: ${i.title}`),
      ...(r.nextStep.trim() ? [`[${r.area === WorkArea.OFFICE ? "Office" : "Personal"}] Next in ${r.fullName}: ${r.nextStep.trim()}`] : []),
    ])
    .slice(0, 8);

  if (activities.length > 0 && (await isAiConfigured())) {
    try {
      const provider = await getAiProvider();
      const promptData = activities.map((a) => ({
        area: a.area,
        repo: a.fullName,
        account: a.username,
        commits: a.commits.slice(0, 20).map((c) => `${c.date ? c.date.slice(0, 10) + ": " : ""}${c.message}`),
        openPrs: a.openPrs.map((p) => `#${p.number} ${p.title}`),
        openIssues: a.openIssues.map((i) => `#${i.number} ${i.title}`),
        nextStep: a.nextStep || undefined,
      }));
      const answer = await provider.complete({
        system:
          "You write a crisp 7-day engineering work summary (highlighting today/yesterday first, plus the week's momentum) from GitHub commits, open PRs, and issues, keeping OFFICE (internship) work strictly separate from PERSONAL projects. Return concise, concrete bullets (no fluff).",
        messages: [{ role: "user", content: `Summarize the developer's last 7 days of GitHub work:\n${JSON.stringify(promptData, null, 2)}` }],
        schema: aiSummarySchema,
        schemaName: "daily_work_summary",
        creativity: "FAITHFUL",
        effort: "low",
        signal,
      });
      summary = answer.summary.trim() || summary;
      if (answer.officeHighlights.length > 0) officeHighlights = answer.officeHighlights;
      if (answer.personalHighlights.length > 0) personalHighlights = answer.personalHighlights;
      if (answer.attentionItems.length > 0) attentionItems = answer.attentionItems;
    } catch (error) {
      logServerError("github ai summary", error);
    }
  }

  await prisma.dailyDigest.upsert({
    where: { day_kind: { day: today, kind: DigestKind.WORK } },
    create: {
      day: today,
      kind: DigestKind.WORK,
      summary,
      bullets: { officeHighlights, personalHighlights, attentionItems, repos: activities },
      meta: { accounts: counts.accounts, officeCommits, personalCommits, openPrs: counts.openPrs, openIssues: counts.openIssues },
      generatedAt: new Date(),
    },
    update: {
      summary,
      bullets: { officeHighlights, personalHighlights, attentionItems, repos: activities },
      meta: { accounts: counts.accounts, officeCommits, personalCommits, openPrs: counts.openPrs, openIssues: counts.openIssues },
      generatedAt: new Date(),
    },
  });
}
