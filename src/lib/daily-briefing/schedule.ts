import "server-only";

import { syncXBookmarks } from "@/lib/bookmarks/sync";
import { dayOf } from "@/lib/calendar-view";
import { syncGitHubWork } from "@/lib/github/sync";
import { zonedTime } from "@/lib/google/slots";
import { refreshEmailDigest } from "@/lib/google/sync";
import { syncLearningHistory } from "@/lib/learning/sync";
import { logServerError } from "@/lib/log";
import { loadSettings, saveSettings } from "@/lib/settings-data";
import type { SyncRangeInput } from "@/lib/sync-range";
import { lastKnownTimeZone } from "@/lib/time-zone";

// Nightly 12:00 AM briefing cron (with automatic morning catch-up if the laptop
// was asleep at midnight). Runs GitHub work summary, Chrome learning history,
// Field Theory X bookmarks, and refreshes today's email digest.
// Email itself continues polling frequently on its own timer in src/lib/google/sync.ts.

const CHECK_EVERY_MS = 15 * 60 * 1000;

const dueOn = (day: string, hour: number, timeZone: string) => {
  const [year, month, date] = day.split("-").map(Number);
  return zonedTime(year, month, date, hour, 0, timeZone);
};

export function nightlyBriefingDue(now: Date, hour: number, timeZone: string, lastRunDay: string | null): boolean {
  const today = dayOf(now, timeZone);
  if (lastRunDay === today) return false;
  return now >= dueOn(today, hour, timeZone);
}

export type NightlyRunResult = {
  day: string;
  github: { accounts: number; commits: number; openPrs: number; openIssues: number };
  learning: { available: boolean; youtubeCount: number; vaultCount: number };
  bookmarks: { imported: number; totalUnread: number; cliRan: boolean };
  problems: string[];
};

const globalForBriefing = globalThis as unknown as {
  nightlyBriefingTimer?: ReturnType<typeof setInterval>;
  nightlyBriefingRunning?: boolean;
};

/** Executes the full nightly briefing pipeline once (safe against concurrent runs). */
export async function runNightlyBriefingNow(range?: SyncRangeInput): Promise<NightlyRunResult | null> {
  if (globalForBriefing.nightlyBriefingRunning) return null;
  globalForBriefing.nightlyBriefingRunning = true;
  const problems: string[] = [];
  const timeZone = await lastKnownTimeZone();
  const today = dayOf(new Date(), timeZone);

  try {
    const [github, learning, bookmarks] = await Promise.all([
      syncGitHubWork({ range }).catch((error) => {
        logServerError("nightly github sync", error);
        problems.push(`GitHub: ${error instanceof Error ? error.message : "sync failed"}`);
        return { accounts: 0, commits: 0, openPrs: 0, openIssues: 0 };
      }),
      syncLearningHistory({ range }).catch((error) => {
        logServerError("nightly learning sync", error);
        problems.push(`Learning: ${error instanceof Error ? error.message : "sync failed"}`);
        return { available: false, youtubeCount: 0, vaultCount: 0 };
      }),
      syncXBookmarks({ runCli: true, range }).catch((error) => {
        logServerError("nightly bookmarks sync", error);
        problems.push(`X Bookmarks: ${error instanceof Error ? error.message : "sync failed"}`);
        return { cliRan: false, cliWarning: undefined, error: undefined, imported: 0, classified: 0, totalUnread: 0, pathUsed: "" };
      }),
    ]);

    if (bookmarks.error || bookmarks.cliWarning) {
      problems.push(`X Bookmarks: ${bookmarks.error ?? bookmarks.cliWarning}`);
    }

    await refreshEmailDigest(range).catch((error) => {
      logServerError("nightly email digest", error);
    });

    await saveSettings({
      nightlyLastRunDay: today,
      nightlyLastRunAt: new Date().toISOString(),
      nightlyLastProblem: problems.length > 0 ? problems.join(" · ") : null,
    });

    return {
      day: today,
      github,
      learning: { available: learning.available, youtubeCount: learning.youtubeCount, vaultCount: learning.vaultCount },
      bookmarks: { imported: bookmarks.imported, totalUnread: bookmarks.totalUnread, cliRan: bookmarks.cliRan },
      problems,
    };
  } finally {
    globalForBriefing.nightlyBriefingRunning = false;
  }
}

async function checkAndRunDue(): Promise<void> {
  const [settings, timeZone] = await Promise.all([loadSettings(), lastKnownTimeZone()]);
  if (!settings.nightlyCronEnabled) return;
  if (!nightlyBriefingDue(new Date(), settings.nightlyCronHour, timeZone, settings.nightlyLastRunDay)) return;
  await runNightlyBriefingNow();
}

/** Starts the 12:00 AM nightly briefing timer (checks every 15 minutes + on startup for catch-up). */
export function startNightlyBriefingSchedule(): void {
  if (globalForBriefing.nightlyBriefingTimer) return;
  const tick = () => void checkAndRunDue().catch((error) => logServerError("nightly briefing schedule", error));
  globalForBriefing.nightlyBriefingTimer = setInterval(tick, CHECK_EVERY_MS);
  globalForBriefing.nightlyBriefingTimer.unref?.();
  // Delay initial catch-up check slightly so DB/migrations settle on boot.
  const boot = setTimeout(tick, 5_000);
  boot.unref?.();
}
