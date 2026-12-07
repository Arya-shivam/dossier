"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { ConnectXButton } from "@/components/connect-x-button";
import { SyncRangePicker } from "@/components/sync-range-picker";
import { toast, toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Toggle } from "@/components/ui/toggle";
import { WorkArea } from "@/generated/prisma/enums";
import { cn } from "@/lib/cn";
import {
  connectGitHubTokenAction,
  disconnectGitHubAccountAction,
  runNightlyBriefingAction,
  saveGitHubClientAction,
  saveNightlySettingsAction,
  saveXCookiesAction,
  syncGitHubWorkAction,
  updateGitHubAccountAreaAction,
} from "@/lib/daily-briefing/actions";

import type { ChromeProfileInfo } from "@/lib/learning/chrome-history";
import type { SecretState } from "@/lib/secrets";
import type { SyncRangeInput } from "@/lib/sync-range";

import { SettingsSectionIntro } from "./settings-screen";

export type GitHubAccountView = {
  id: string;
  username: string;
  name: string;
  defaultArea: WorkArea;
  lastSync: string | null;
  syncProblem: string | null;
  repoCount: number;
};

export type GitHubClientView = {
  id: string;
  idState: "set" | "env" | "none" | "unreadable";
  secretState: "set" | "env" | "none" | "unreadable";
};

export type NightlySettingsView = {
  nightlyCronEnabled: boolean;
  nightlyCronHour: number;
  nightlyLastRun: string | null;
  nightlyLastProblem: string | null;
  chromeHistoryPath: string;
  defaultChromePath: string;
  chromeProfiles: ChromeProfileInfo[];
  fieldTheoryPath: string;
  defaultFieldTheoryPath: string;
  xCookieCt0State: SecretState;
  xCookieAuthTokenState: SecretState;
  desktopXConnectAvailable: boolean;
};

const HOURS = Array.from({ length: 24 }, (_, hour) => ({
  value: hour,
  label: hour === 0 ? "12:00 AM (Midnight)" : hour < 12 ? `${hour}:00 AM` : hour === 12 ? "12:00 PM" : `${hour - 12}:00 PM`,
}));

export function GitHubSection({
  accounts,
  client,
  redirectUri,
  nightly,
  outcome,
}: {
  accounts: GitHubAccountView[];
  client: GitHubClientView;
  redirectUri: string;
  nightly: NightlySettingsView;
  outcome: string | null;
}) {
  const router = useRouter();
  const [clientId, setClientId] = useState(client.id);
  const [clientSecret, setClientSecret] = useState("");
  const [token, setToken] = useState("");
  const [tokenArea, setTokenArea] = useState<WorkArea>(WorkArea.PERSONAL);
  const [cronEnabled, setCronEnabled] = useState(nightly.nightlyCronEnabled);
  const [cronHour, setCronHour] = useState(nightly.nightlyCronHour);
  const [chromePath, setChromePath] = useState(nightly.chromeHistoryPath);
  const [ftPath, setFtPath] = useState(nightly.fieldTheoryPath);
  const [xCt0, setXCt0] = useState("");
  const [xAuthToken, setXAuthToken] = useState("");
  const [syncRange, setSyncRange] = useState<SyncRangeInput>({ preset: "7d" });
  const [busy, startBusy] = useTransition();

  const xCookiesSaved = nightly.xCookieCt0State === "set" && nightly.xCookieAuthTokenState === "set";
  const hasAnyXCookie = nightly.xCookieCt0State !== "none" || nightly.xCookieAuthTokenState !== "none";

  const oauthReady = Boolean(client.id && (client.secretState === "set" || client.secretState === "env"));

  const saveOAuth = () =>
    startBusy(async () => {
      const res = await saveGitHubClientAction({
        id: clientId.trim(),
        ...(clientSecret.trim() ? { secret: { action: "set", value: clientSecret.trim() } } : {}),
      });
      if (toastResult(res).ok) {
        setClientSecret("");
        router.refresh();
      }
    });

  const addPat = () =>
    startBusy(async () => {
      const res = await connectGitHubTokenAction({ token, defaultArea: tokenArea });
      if (toastResult(res).ok) {
        setToken("");
        router.refresh();
      }
    });

  const disconnect = (accountId: string) =>
    startBusy(async () => {
      if (toastResult(await disconnectGitHubAccountAction({ accountId })).ok) router.refresh();
    });

  const changeArea = (accountId: string, defaultArea: WorkArea) =>
    startBusy(async () => {
      if (toastResult(await updateGitHubAccountAreaAction({ accountId, defaultArea })).ok) router.refresh();
    });

  const syncGitHub = () =>
    startBusy(async () => {
      toastResult(await syncGitHubWorkAction({ range: syncRange }));
      router.refresh();
    });

  const runNightly = () =>
    startBusy(async () => {
      toastResult(await runNightlyBriefingAction({ range: syncRange }));
      router.refresh();
    });

  const saveXCookies = () =>
    startBusy(async () => {
      const res = await saveXCookiesAction({
        ct0: xCt0.trim() ? { action: "set", value: xCt0.trim() } : { action: "keep" },
        authToken: xAuthToken.trim() ? { action: "set", value: xAuthToken.trim() } : { action: "keep" },
      });
      if (toastResult(res).ok) {
        setXCt0("");
        setXAuthToken("");
        router.refresh();
      }
    });

  const clearXCookies = () =>
    startBusy(async () => {
      const res = await saveXCookiesAction({
        ct0: { action: "clear" },
        authToken: { action: "clear" },
      });
      if (toastResult(res).ok) {
        setXCt0("");
        setXAuthToken("");
        router.refresh();
      }
    });

  const saveNightly = (next: { nightlyCronEnabled?: boolean; nightlyCronHour?: number; chromeHistoryPath?: string; fieldTheoryPath?: string }) =>
    startBusy(async () => {
      if (toastResult(await saveNightlySettingsAction(next)).ok) router.refresh();
    });

  const copyRedirect = async () => {
    try {
      await navigator.clipboard.writeText(redirectUri);
      toast("Copied GitHub callback URL.");
    } catch {
      toast("Could not copy automatically.");
    }
  };

  return (
    <>
      <SettingsSectionIntro title="GitHub & Nightly Briefing">
        Connect multiple GitHub accounts (personal and office/internship) for automatic daily AI work summaries, and configure your 12:00 AM nightly briefing cron for GitHub, Chrome learning history, and Field Theory X bookmarks.
      </SettingsSectionIntro>

      {outcome && (
        <Card className="border-primary/40 bg-selected/40 text-sm">
          {outcome === "connected"
            ? "Connected GitHub account."
            : outcome === "denied"
              ? "GitHub authorization was cancelled."
              : "Could not complete GitHub sign-in. Check your OAuth app credentials below."}
        </Card>
      )}

      {/* Connected GitHub accounts */}
      <Card className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-field font-medium">Connected GitHub accounts ({accounts.length})</h3>
            <p className="text-meta text-muted">Link as many accounts as you need — tag each one as Personal or Office (internship).</p>
          </div>
          {accounts.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <SyncRangePicker
                value={syncRange}
                onChange={setSyncRange}
                size="sm"
                disabled={busy}
                ariaLabel="GitHub settings sync range"
              />
              <Button variant="secondary" size="sm" onClick={syncGitHub} disabled={busy}>
                {busy ? "Syncing…" : "Sync GitHub now"}
              </Button>
            </div>
          )}
        </div>

        {accounts.length > 0 ? (
          <ul className="flex flex-col divide-y divide-line">
            {accounts.map((account) => (
              <li key={account.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="flex flex-col gap-0.5">
                  <span className="flex items-center gap-2 text-control font-medium">
                    <span aria-hidden className="size-2 rounded-full bg-success" />
                    @{account.username}
                    {account.name && <span className="font-normal text-muted">({account.name})</span>}
                  </span>
                  <span className={cn("text-meta", account.syncProblem ? "text-error" : "text-muted")}>
                    {account.syncProblem ?? (account.lastSync ? `Synced ${account.lastSync} · ${account.repoCount} repos tracked` : "Not synced yet")}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Select
                    aria-label={`Default area for ${account.username}`}
                    className="w-32"
                    value={account.defaultArea}
                    onChange={(event) => changeArea(account.id, event.target.value as WorkArea)}
                  >
                    <option value={WorkArea.PERSONAL}>Personal</option>
                    <option value={WorkArea.OFFICE}>Office (HK)</option>
                  </Select>
                  <Button variant="danger-outline" size="sm" onClick={() => disconnect(account.id)} disabled={busy}>
                    Disconnect
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No GitHub accounts connected yet.</p>
        )}

        {oauthReady && (
          <div className="flex flex-wrap gap-2 border-t border-line pt-4">
            <a href="/api/github/connect?area=PERSONAL" className={buttonClassName("primary", "sm", "hover:text-on-primary")}>
              + Connect Personal GitHub (OAuth)
            </a>
            <a href="/api/github/connect?area=OFFICE" className={buttonClassName("secondary", "sm")}>
              + Connect Office GitHub (OAuth)
            </a>
          </div>
        )}
      </Card>

      {/* Quick PAT connect (works with zero OAuth setup!) */}
      <Card className="flex flex-col gap-3">
        <h3 className="text-field font-medium">Quick connect with Personal Access Token</h3>
        <p className="text-meta text-muted">
          Fastest way to add multiple accounts with zero OAuth setup: create a classic token with <code>repo</code> + <code>read:user</code> (or fine-grained read token) and paste it here. Stored encrypted with AES-256-GCM.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <Input
            label="GitHub token"
            type="password"
            placeholder="ghp_… or github_pat_…"
            className="min-w-0 flex-[1_1_260px]"
            value={token}
            onChange={(event) => setToken(event.target.value)}
          />
          <Select label="Default area" className="w-36" value={tokenArea} onChange={(event) => setTokenArea(event.target.value as WorkArea)}>
            <option value={WorkArea.PERSONAL}>Personal</option>
            <option value={WorkArea.OFFICE}>Office (HK)</option>
          </Select>
          <Button variant="primary" onClick={addPat} disabled={busy || !token.trim()}>
            + Add account
          </Button>
        </div>
      </Card>

      {/* Optional GitHub OAuth App config */}
      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-field font-medium">GitHub OAuth App (optional 1-click sign-in)</h3>
          <Button variant="secondary" size="sm" onClick={() => void copyRedirect()}>
            Copy callback URL
          </Button>
        </div>
        <p className="text-meta text-muted">
          Create a GitHub OAuth App in GitHub → Settings → Developer settings → OAuth Apps with callback URL <code className="break-all">{redirectUri}</code>.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            label="Client ID"
            value={clientId}
            placeholder="Ov23li…"
            onChange={(event) => setClientId(event.target.value)}
          />
          <Input
            label="Client Secret"
            type="password"
            placeholder={client.secretState === "set" || client.secretState === "env" ? "Saved (leave blank to keep)" : "Paste client secret"}
            value={clientSecret}
            onChange={(event) => setClientSecret(event.target.value)}
          />
        </div>
        <div>
          <Button variant="secondary" size="sm" onClick={saveOAuth} disabled={busy}>
            Save OAuth App
          </Button>
        </div>
      </Card>

      {/* Nightly 12 AM cron & local paths */}
      <Card padding="none" className="flex flex-col px-7 pt-1.5 pb-6">
        <Toggle
          className="py-4"
          label="Nightly AI briefing cron"
          description="Automatically syncs GitHub work, local Chrome learning history (YouTube + Vault), and Field Theory X bookmarks at the scheduled hour (catches up on laptop wake if missed)."
          checked={cronEnabled}
          onCheckedChange={(checked) => {
            setCronEnabled(checked);
            saveNightly({ nightlyCronEnabled: checked });
          }}
        />
        <div className="flex flex-col gap-4 border-t border-line pt-4">
          <div className="flex flex-wrap items-end gap-4">
            <Select
              label="Run nightly at"
              className="w-52"
              value={cronHour}
              onChange={(event) => {
                const hour = Number(event.target.value);
                setCronHour(hour);
                saveNightly({ nightlyCronHour: hour });
              }}
            >
              {HOURS.map((h) => (
                <option key={h.value} value={h.value}>
                  {h.label}
                </option>
              ))}
            </Select>
            <SyncRangePicker
              value={syncRange}
              onChange={setSyncRange}
              disabled={busy}
              ariaLabel="Nightly briefing sync range"
            />
            <Button variant="secondary" onClick={runNightly} disabled={busy}>
              {busy ? "Running…" : "Run nightly briefing now"}
            </Button>
            <p className={cn("pb-2 text-meta", nightly.nightlyLastProblem ? "text-error" : "text-muted")}>
              {nightly.nightlyLastProblem ?? (nightly.nightlyLastRun ? `Last ran ${nightly.nightlyLastRun}` : "Hasn't run yet")}
            </p>
          </div>

          {nightly.chromeProfiles.length > 0 && (
            <Select
              label="Chrome profile to sync"
              value={
                nightly.chromeProfiles.find(
                  (p) => p.historyPath.toLowerCase() === (chromePath || nightly.defaultChromePath).toLowerCase(),
                )?.historyPath ?? "__custom__"
              }
              onChange={(event) => {
                const value = event.target.value;
                if (value === "__custom__") return;
                setChromePath(value);
                saveNightly({ chromeHistoryPath: value });
                const chosen = nightly.chromeProfiles.find((p) => p.historyPath === value);
                if (chosen) toast(`Chrome sync profile set to ${chosen.label}.`);
              }}
            >
              {nightly.chromeProfiles.map((p) => (
                <option key={p.dir} value={p.historyPath}>
                  {p.label}
                </option>
              ))}
              {!nightly.chromeProfiles.some(
                (p) => p.historyPath.toLowerCase() === (chromePath || nightly.defaultChromePath).toLowerCase(),
              ) && <option value="__custom__">Custom path</option>}
            </Select>
          )}

          <div className="grid gap-4 pt-2 sm:grid-cols-2">
            <Input
              label="Chrome History SQLite path (optional)"
              placeholder={nightly.defaultChromePath}
              hint="Automatically filled when you choose a Chrome profile above."
              value={chromePath}
              onChange={(event) => setChromePath(event.target.value)}
              onBlur={() => saveNightly({ chromeHistoryPath: chromePath })}
            />
            <Input
              label="Field Theory bookmarks.jsonl path (optional)"
              placeholder={nightly.defaultFieldTheoryPath}
              hint="Leave empty for ~/.fieldtheory/bookmarks/bookmarks.jsonl."
              value={ftPath}
              onChange={(event) => setFtPath(event.target.value)}
              onBlur={() => saveNightly({ fieldTheoryPath: ftPath })}
            />
          </div>

          <div className="flex flex-col gap-3 border-t border-line pt-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-[1_1_280px]">
                <h4 className="text-control font-medium text-ink">X Bookmarks automatic sync</h4>
                <p className="text-meta text-muted">
                  Sign into X once inside Almanac so bookmark sync runs automatically every day — even while Chrome is open. Session cookies are stored encrypted with AES-256-GCM and refreshed automatically.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <span className={cn("inline-flex items-center gap-1.5 text-meta font-medium", xCookiesSaved ? "text-success" : "text-muted")}>
                  <span aria-hidden className={cn("size-2 rounded-full", xCookiesSaved ? "bg-success" : "bg-muted/50")} />
                  {xCookiesSaved ? "Connected (AES-256-GCM)" : "Not connected"}
                </span>
                {nightly.desktopXConnectAvailable && (
                  <ConnectXButton
                    connected={xCookiesSaved}
                    size="sm"
                    showDisconnect
                  />
                )}
              </div>
            </div>

            <details className="rounded-control border border-line/70 px-3.5 py-2.5">
              <summary className="cursor-pointer text-meta font-medium text-muted hover:text-ink">
                Advanced: paste X cookies manually ({xCookiesSaved ? "saved" : "optional"})
              </summary>
              <div className="mt-3 flex flex-col gap-3">
                <p className="text-meta text-muted">
                  Fallback for non-desktop installs: copy <code>ct0</code> and <code>auth_token</code> from{" "}
                  <code>x.com</code> (DevTools → Application → Cookies → <code>https://x.com</code>).
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Input
                    label="ct0 cookie"
                    type="password"
                    placeholder={nightly.xCookieCt0State === "set" ? "Saved (leave blank to keep)" : "Paste ct0 value from x.com"}
                    value={xCt0}
                    onChange={(event) => setXCt0(event.target.value)}
                  />
                  <Input
                    label="auth_token cookie"
                    type="password"
                    placeholder={nightly.xCookieAuthTokenState === "set" ? "Saved (leave blank to keep)" : "Paste auth_token value from x.com"}
                    value={xAuthToken}
                    onChange={(event) => setXAuthToken(event.target.value)}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={saveXCookies}
                    disabled={busy || (!xCt0.trim() && !xAuthToken.trim())}
                  >
                    Save X cookies
                  </Button>
                  {hasAnyXCookie && (
                    <Button variant="danger-outline" size="sm" onClick={clearXCookies} disabled={busy}>
                      Clear saved cookies
                    </Button>
                  )}
                </div>
              </div>
            </details>
          </div>
        </div>
      </Card>
    </>
  );
}
