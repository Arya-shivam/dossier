"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { PageHeader } from "@/components/page-header";
import { SyncRangePicker } from "@/components/sync-range-picker";
import { toast, toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  addLearningGoalAction,
  addLearningResourceAction,
  deleteLearningGoalAction,
  deleteLearningResourceAction,
  saveNightlySettingsAction,
  syncLearningHistoryAction,
  toggleLearningGoalAction,
} from "@/lib/daily-briefing/actions";
import type { ChromeProfileInfo, ChromeVisit } from "@/lib/learning/chrome-history";
import type { SyncRangeInput } from "@/lib/sync-range";

type LearningDigestView = {
  day: string;
  summary: string;
  generatedAt: string;
  studyHighlights: string[];
  suggestedNextStep: string;
  youtube: ChromeVisit[];
  vaultPages: ChromeVisit[];
  available: boolean;
  chromePath: string | null;
  error: string | null;
};

type GoalView = {
  id: string;
  title: string;
  topic: string;
  done: boolean;
};

type ResourceView = {
  id: string;
  name: string;
  url: string;
  domain: string;
  topic: string;
  notes: string;
};

const SUGGESTED_SITES = [
  { name: "TakeUForward", url: "https://takeuforward.org", topic: "DSA" },
  { name: "Go by Example", url: "https://gobyexample.com", topic: "Golang" },
  { name: "roadmap.sh", url: "https://roadmap.sh", topic: "DevOps" },
];

export function LearningScreen({
  digest,
  chromeProfiles,
  selectedChromePath,
  goals,
  resources,
}: {
  digest: LearningDigestView | null;
  chromeProfiles: ChromeProfileInfo[];
  selectedChromePath: string;
  goals: GoalView[];
  resources: ResourceView[];
}) {
  const router = useRouter();
  const [busy, startBusy] = useTransition();
  const [profilePath, setProfilePath] = useState(selectedChromePath);
  const [syncRange, setSyncRange] = useState<SyncRangeInput>({ preset: "7d" });

  const [goalTitle, setGoalTitle] = useState("");
  const [goalTopic, setGoalTopic] = useState("");

  const [siteName, setSiteName] = useState("");
  const [siteUrl, setSiteUrl] = useState("");
  const [siteTopic, setSiteTopic] = useState("");
  const [siteNotes, setSiteNotes] = useState("");

  const syncNow = () =>
    startBusy(async () => {
      toastResult(await syncLearningHistoryAction({ range: syncRange }));
      router.refresh();
    });

  const selectProfile = (nextPath: string) => {
    setProfilePath(nextPath);
    startBusy(async () => {
      const res = toastResult(await saveNightlySettingsAction({ chromeHistoryPath: nextPath }));
      if (res.ok) {
        const chosen = chromeProfiles.find((p) => p.historyPath === nextPath);
        toast(chosen ? `Switched to ${chosen.label} — syncing history…` : "Updated Chrome profile — syncing history…");
        toastResult(await syncLearningHistoryAction({ range: syncRange }));
        router.refresh();
      }
    });
  };

  const addGoal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!goalTitle.trim()) return;
    startBusy(async () => {
      const res = toastResult(await addLearningGoalAction({ title: goalTitle.trim(), topic: goalTopic.trim() }));
      if (res.ok) {
        setGoalTitle("");
        setGoalTopic("");
        router.refresh();
      }
    });
  };

  const toggleGoal = (id: string, done: boolean) =>
    startBusy(async () => {
      if (toastResult(await toggleLearningGoalAction({ id, done })).ok) router.refresh();
    });

  const removeGoal = (id: string) =>
    startBusy(async () => {
      if (toastResult(await deleteLearningGoalAction({ id })).ok) router.refresh();
    });

  const addSite = (e: React.FormEvent) => {
    e.preventDefault();
    if (!siteName.trim() || !siteUrl.trim()) return;
    startBusy(async () => {
      const res = toastResult(
        await addLearningResourceAction({
          name: siteName.trim(),
          url: siteUrl.trim(),
          topic: siteTopic.trim(),
          notes: siteNotes.trim(),
        }),
      );
      if (res.ok) {
        setSiteName("");
        setSiteUrl("");
        setSiteTopic("");
        setSiteNotes("");
        router.refresh();
      }
    });
  };

  const quickAddSite = (site: { name: string; url: string; topic: string }) =>
    startBusy(async () => {
      if (toastResult(await addLearningResourceAction({ ...site, notes: "" })).ok) router.refresh();
    });

  const removeSite = (id: string) =>
    startBusy(async () => {
      if (toastResult(await deleteLearningResourceAction({ id })).ok) router.refresh();
    });

  const openCount = goals.filter((g) => !g.done).length;
  const knownProfile = chromeProfiles.some((p) => p.historyPath.toLowerCase() === profilePath.toLowerCase());

  return (
    <>
      <PageHeader
        title="Learning"
        description={`${goals.filter((g) => !g.done).length} open goals${digest ? ` · ${digest.youtube.length} study videos and ${digest.vaultPages.length} vault pages, ${digest.day}` : ""}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {chromeProfiles.length > 0 && (
              <Select
                aria-label="Chrome profile to sync"
                className="w-[240px]"
                value={knownProfile ? chromeProfiles.find((p) => p.historyPath.toLowerCase() === profilePath.toLowerCase())!.historyPath : profilePath}
                disabled={busy}
                onChange={(e) => selectProfile(e.target.value)}
              >
                {chromeProfiles.map((p) => (
                  <option key={p.dir} value={p.historyPath}>
                    {p.label}
                  </option>
                ))}
                {!knownProfile && profilePath && <option value={profilePath}>Custom: {profilePath}</option>}
              </Select>
            )}
            <SyncRangePicker
              value={syncRange}
              onChange={setSyncRange}
              disabled={busy}
              ariaLabel="Chrome learning sync range"
            />
            <Link href="/settings?section=github" className={buttonClassName("secondary", "md")}>
              Chrome path
            </Link>
            <Button variant="primary" onClick={syncNow} disabled={busy}>
              {busy ? "Syncing…" : "Sync Chrome history now"}
            </Button>
          </div>
        }
      />

      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-6 px-6 pb-16 sm:px-8 lg:px-10">
        {/* AI Study Summary Card */}
        <Card className="flex flex-col gap-4">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div>
              <h2 className="font-serif text-section">Recent Study Summary</h2>
              <p className="text-meta text-muted">
                {digest ? `Synced for ${digest.day}` : "Click Sync Chrome history now to scan your YouTube & Vault history."}
              </p>
            </div>
            {digest && (
              <div className="flex flex-wrap gap-4 text-meta text-muted">
                <span>
                  <strong className="text-ink">{digest.vaultPages.length}</strong> vault pages
                </span>
                <span>
                  <strong className="text-ink">{digest.youtube.length}</strong> study videos
                </span>
                <span>
                  <strong className="text-ink">{openCount}</strong> open goals
                </span>
              </div>
            )}
          </div>

          <p className="text-sm leading-relaxed text-ink">
            {digest?.summary ??
              "Almanac safely copies your local Chrome History database to a temp file, filters strictly to YouTube and the websites in your Learning Vault below, and drops entertainment videos with AI."}
          </p>

          {digest?.suggestedNextStep && (
            <div className="rounded-control border border-line bg-hover/60 px-3.5 py-2.5 text-sm">
              <span className="font-medium text-ink">Suggested next step: </span>
              <span className="text-muted">{digest.suggestedNextStep}</span>
            </div>
          )}

          {digest && digest.studyHighlights.length > 0 && digest.vaultPages.length + digest.youtube.length === 0 && (
            <ul className="flex flex-col gap-1.5 border-t border-line pt-3 text-sm text-ink">
              {digest.studyHighlights.map((item, idx) => (
                <li key={idx} className="flex gap-2">
                  <span className="text-muted">•</span>
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          )}

          {digest && (digest.vaultPages.length > 0 || digest.youtube.length > 0) && (
            <div className="grid grid-cols-1 gap-4 border-t border-line pt-4 md:grid-cols-2">
              <div className="flex flex-col gap-2">
                <h3 className="text-sm font-medium text-ink">Vault pages read</h3>
                {digest.vaultPages.length === 0 ? (
                  <p className="text-meta text-muted">No visits to your Learning Vault domains in the last 36 hours.</p>
                ) : (
                  <ul className="flex flex-col gap-1.5">
                    {digest.vaultPages.map((v, idx) => (
                      <li key={idx} className="text-sm">
                        <a
                          href={v.url}
                          target="_blank"
                          rel="noreferrer"
                          className="font-medium text-ink underline-offset-2 hover:underline"
                        >
                          {v.title}
                        </a>
                        <span className="ml-2 text-meta text-muted">
                          {v.topic ? `[${v.topic}] ` : ""}
                          {v.domain}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="flex flex-col gap-2">
                <h3 className="text-sm font-medium text-ink">Study videos</h3>
                {digest.youtube.length === 0 ? (
                  <p className="text-meta text-muted">No tech/learning YouTube videos kept from the last 36 hours.</p>
                ) : (
                  <ul className="flex flex-col gap-1.5">
                    {digest.youtube.slice(0, 6).map((v, idx) => (
                      <li key={idx} className="text-sm">
                        <a
                          href={v.url}
                          target="_blank"
                          rel="noreferrer"
                          className="font-medium text-ink underline-offset-2 hover:underline"
                        >
                          {v.title}
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
                {digest.youtube.length > 6 && (
                  <details className="text-sm">
                    <summary className="cursor-pointer text-meta font-medium text-muted hover:text-ink">Show {digest.youtube.length - 6} more</summary>
                    <ul className="mt-1.5 flex flex-col gap-1.5">
                      {digest.youtube.slice(6).map((v, idx) => (
                      <li key={idx + 6} className="text-sm">
                        <a
                          href={v.url}
                          target="_blank"
                          rel="noreferrer"
                          className="font-medium text-ink underline-offset-2 hover:underline"
                        >
                          {v.title}
                        </a>
                      </li>
                    ))}
                    </ul>
                  </details>
                )}
              </div>
            </div>
          )}
        </Card>

        {/* Weekly Focus Goals + Website Vault */}
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
          {/* Weekly Goals */}
          <Card className="flex flex-col gap-4">
            <div className="flex items-baseline justify-between gap-2">
              <div>
                <h2 className="text-field font-medium">Weekly Focus Goals</h2>
                <p className="text-meta text-muted">Manual topics you want to finish this week (used to guide your AI study recap).</p>
              </div>
              <span className="text-meta text-muted">{openCount} active</span>
            </div>

            <form onSubmit={addGoal} className="flex flex-wrap gap-2">
              <Input
                aria-label="Goal title"
                placeholder="e.g. Finish Go concurrency patterns & 10 DP problems"
                value={goalTitle}
                onChange={(e) => setGoalTitle(e.target.value)}
                className="min-w-[200px] flex-1"
              />
              <Input
                aria-label="Topic tag"
                placeholder="Topic (Go, DevOps…)"
                value={goalTopic}
                onChange={(e) => setGoalTopic(e.target.value)}
                className="w-[140px]"
              />
              <Button type="submit" variant="primary" size="sm" disabled={busy || !goalTitle.trim()}>
                Add
              </Button>
            </form>

            {goals.length === 0 ? (
              <p className="border-t border-line py-4 text-sm text-muted">No weekly goals yet. Add 2–3 focused topics above.</p>
            ) : (
              <ul className="divide-y divide-line border-t border-line">
                {goals.map((goal) => (
                  <li key={goal.id} className="flex items-center gap-3 py-2.5">
                    <input
                      type="checkbox"
                      checked={goal.done}
                      disabled={busy}
                      onChange={() => toggleGoal(goal.id, !goal.done)}
                      className="size-4 cursor-pointer accent-ink"
                      aria-label={`Mark "${goal.title}" ${goal.done ? "incomplete" : "done"}`}
                    />
                    <span className={`min-w-0 flex-1 text-sm ${goal.done ? "text-muted line-through" : "text-ink"}`}>
                      {goal.title}
                      {goal.topic && (
                        <span className="ml-2 rounded-[6px] bg-hover px-1.5 py-0.5 text-xs text-muted">{goal.topic}</span>
                      )}
                    </span>
                    <Button variant="text" size="sm" disabled={busy} onClick={() => removeGoal(goal.id)}>
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {/* Learning Website Vault */}
          <Card className="flex flex-col gap-4">
            <div className="flex items-baseline justify-between gap-2">
              <div>
                <h2 className="text-field font-medium">Learning Website Vault</h2>
                <p className="text-meta text-muted">
                  Quick-launch your favorite study sites. Chrome History sync only tracks YouTube plus domains saved here.
                </p>
              </div>
              <span className="text-meta text-muted">{resources.length} sites</span>
            </div>

            <form onSubmit={addSite} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Input
                aria-label="Website name"
                placeholder="Site name (e.g. TakeUForward)"
                value={siteName}
                onChange={(e) => setSiteName(e.target.value)}
              />
              <Input
                aria-label="Website URL"
                placeholder="URL (e.g. takeuforward.org)"
                value={siteUrl}
                onChange={(e) => setSiteUrl(e.target.value)}
              />
              <Input
                aria-label="Topic"
                placeholder="Topic (DSA, Go, DevOps…)"
                value={siteTopic}
                onChange={(e) => setSiteTopic(e.target.value)}
              />
              <div className="flex gap-2">
                <Input
                  aria-label="Short note"
                  placeholder="Optional note"
                  value={siteNotes}
                  onChange={(e) => setSiteNotes(e.target.value)}
                  className="flex-1"
                />
                <Button type="submit" variant="primary" size="sm" disabled={busy || !siteName.trim() || !siteUrl.trim()}>
                  Save
                </Button>
              </div>
            </form>

            {resources.length === 0 ? (
              <div className="flex flex-col gap-2.5 border-t border-line pt-4">
                <p className="text-sm text-muted">Your vault is empty. Quick-add a starter site or add your own above:</p>
                <div className="flex flex-wrap gap-2">
                  {SUGGESTED_SITES.map((s) => (
                    <Button key={s.url} size="sm" variant="secondary" disabled={busy} onClick={() => quickAddSite(s)}>
                      + {s.name} ({s.topic})
                    </Button>
                  ))}
                </div>
              </div>
            ) : (
              <ul className="divide-y divide-line border-t border-line">
                {resources.map((res) => (
                  <li key={res.id} className="flex items-center justify-between gap-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={res.url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-sm font-medium text-ink underline-offset-2 hover:underline"
                        >
                          {res.name} ↗
                        </a>
                        {res.topic && (
                          <span className="rounded-[6px] bg-hover px-1.5 py-0.5 text-xs text-muted">{res.topic}</span>
                        )}
                      </div>
                      <p className="truncate text-meta text-muted">
                        {res.domain}
                        {res.notes ? ` · ${res.notes}` : ""}
                      </p>
                    </div>
                    <Button variant="text" size="sm" disabled={busy} onClick={() => removeSite(res.id)}>
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
