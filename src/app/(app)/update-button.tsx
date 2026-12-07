"use client";

import {
  ArrowUpCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { Dialog } from "radix-ui";
import { useCallback, useEffect, useState } from "react";

import { buttonClassName } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import {
  formatUpdateBytes,
  formatVersionTag,
  isUpdateBusy,
  OPEN_UPDATE_DIALOG_EVENT,
  type DesktopUpdateState,
} from "@/lib/desktop-updater";
import { UPGRADE_GUIDE_URL, type Release } from "@/lib/releases";

import { useSidebarCollapsed } from "./sidebar-frame";

const IDLE_POLL_MS = 60_000;
const ACTIVE_POLL_MS = 400;

function initialDesktopState(currentVersion: string, initialUpdate: Release | null): DesktopUpdateState {
  if (initialUpdate) {
    return {
      status: "available",
      currentVersion,
      available: true,
      version: initialUpdate.version,
      notes: null,
      publishedAt: null,
      releaseUrl: initialUpdate.url,
      canAutoInstall: false,
      mode: null,
      progress: null,
      error: null,
      lastCheckedAt: null,
    };
  }
  return {
    status: "idle",
    currentVersion,
    available: false,
    version: null,
    notes: null,
    publishedAt: null,
    releaseUrl: null,
    canAutoInstall: false,
    mode: null,
    progress: null,
    error: null,
    lastCheckedAt: null,
  };
}

/**
 * Desktop sidebar Update button & frosted-glass Update Dialog (ADR-019).
 *
 * When a newer release is published, the button highlights with a glowing
 * notification dot (in both expanded and collapsed sidebar states) and lets the
 * user download, verify, and install the update in place with one click.
 */
export function DesktopUpdateButton({
  currentVersion,
  initialUpdate,
}: {
  currentVersion: string;
  initialUpdate: Release | null;
}) {
  const collapsed = useSidebarCollapsed();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<DesktopUpdateState>(() =>
    initialDesktopState(currentVersion, initialUpdate),
  );

  const fetchStatus = useCallback(async () => {
    try {
      const response = await fetch("/api/desktop/update", { cache: "no-store" });
      if (!response.ok) return;
      const next = (await response.json()) as DesktopUpdateState;
      // Preserve an SSR-known update if the Rust background check hasn't run yet.
      setState((prev) => {
        if (next.status === "idle" && prev.available && prev.version) {
          return prev;
        }
        return next;
      });
    } catch {
      // During the final "installing" phase Rust stops the Node sidecar before
      // launching NSIS — keep the calm installing banner instead of showing an error.
    }
  }, []);

  const triggerCheck = useCallback(async () => {
    setState((prev) => ({ ...prev, status: "checking", error: null }));
    try {
      const response = await fetch("/api/desktop/update", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "check" }),
        cache: "no-store",
      });
      if (!response.ok) {
        setState((prev) => ({
          ...prev,
          status: "error",
          error: "Couldn't check for updates right now.",
        }));
        return;
      }
      const next = (await response.json()) as DesktopUpdateState;
      setState(next);
    } catch {
      setState((prev) => ({
        ...prev,
        status: "error",
        error: "Couldn't reach the desktop updater. Try again in a moment.",
      }));
    }
  }, []);

  const triggerInstall = useCallback(async () => {
    setState((prev) => ({
      ...prev,
      status: "downloading",
      error: null,
      progress: { downloaded: 0, total: null, percent: 0 },
    }));
    try {
      const response = await fetch("/api/desktop/update", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "install" }),
        cache: "no-store",
      });
      if (!response.ok) {
        setState((prev) => ({
          ...prev,
          status: "error",
          progress: null,
          error: "Could not start the update download.",
        }));
        return;
      }
      const next = (await response.json()) as DesktopUpdateState;
      setState(next);
    } catch {
      setState((prev) =>
        prev.status === "installing"
          ? prev
          : {
              ...prev,
              status: "error",
              progress: null,
              error: "Could not start the update download.",
            },
      );
    }
  }, []);

  // Read cached native status immediately on mount.
  useEffect(() => {
    let active = true;
    fetch("/api/desktop/update", { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<DesktopUpdateState>) : null))
      .then((next) => {
        if (!active || !next) return;
        setState((prev) => (next.status === "idle" && prev.available && prev.version ? prev : next));
      })
      .catch(() => {
        // Ignore transient loopback errors on mount or during teardown.
      });
    return () => {
      active = false;
    };
  }, []);

  // Poll rapidly during active check/download/install, every 1s while the dialog is
  // open (so System Tray checks reflect immediately), and quietly every 60s when idle
  // so the notification dot lights up automatically once Rust's background check spots a release.
  useEffect(() => {
    const busy = isUpdateBusy(state.status);
    const intervalMs = busy ? ACTIVE_POLL_MS : open ? 1_000 : IDLE_POLL_MS;
    const timer = window.setInterval(() => {
      void fetchStatus();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [state.status, open, fetchStatus]);

  // Allow System Tray ("Check for Updates…") or Settings -> About to open this dialog.
  useEffect(() => {
    const onOpen = () => {
      setOpen(true);
      void fetchStatus();
    };
    window.addEventListener(OPEN_UPDATE_DIALOG_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_UPDATE_DIALOG_EVENT, onOpen);
  }, [fetchStatus]);

  const hasUpdate = state.available && Boolean(state.version);
  const isDownloading = state.status === "downloading";
  const isInstalling = state.status === "installing";
  const isChecking = state.status === "checking";
  const percent = state.progress?.percent ?? null;

  const buttonLabel = isInstalling
    ? "Installing update…"
    : isDownloading
      ? percent !== null
        ? `Updating… ${percent}%`
        : "Downloading update…"
      : hasUpdate
        ? "Update available"
        : "Updates";

  const tooltip = hasUpdate && state.version
    ? `Update available (${formatVersionTag(state.version)})`
    : buttonLabel;

  const releaseUrl = state.releaseUrl ?? UPGRADE_GUIDE_URL;

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && isInstalling) return;
        setOpen(nextOpen);
        if (nextOpen) void fetchStatus();
      }}
    >
      <Dialog.Trigger asChild>
        <button
          type="button"
          title={collapsed || hasUpdate ? tooltip : undefined}
          aria-label={collapsed ? tooltip : undefined}
          data-update-available={hasUpdate ? "true" : undefined}
          className={cn(
            "relative flex w-full items-center gap-1.5 overflow-hidden rounded-control px-3 py-1.5 text-left text-sm font-medium motion-safe:transition-colors",
            collapsed && "justify-center px-1.5",
            hasUpdate || isDownloading || isInstalling
              ? "bg-primary/12 text-ink ring-1 ring-primary/30 hover:bg-primary/18"
              : "text-muted hover:bg-hover hover:text-ink",
          )}
        >
          <span className="relative inline-flex shrink-0 items-center justify-center">
            {isDownloading || isInstalling || isChecking ? (
              <Loader2 size={16} aria-hidden="true" className="animate-spin text-primary" />
            ) : hasUpdate ? (
              <ArrowUpCircle size={16} aria-hidden="true" className="text-primary" />
            ) : (
              <RefreshCw size={16} aria-hidden="true" />
            )}
            {hasUpdate && !isDownloading && !isInstalling && (
              <span
                aria-hidden="true"
                data-testid="update-available-dot"
                className="absolute -top-0.5 -right-0.5 flex size-2"
              >
                <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-500 opacity-75 motion-safe:animate-ping" />
                <span className="relative inline-flex size-2 rounded-full bg-emerald-500 ring-2 ring-sidebar" />
              </span>
            )}
          </span>
          <span className={cn("truncate", collapsed && "sr-only")}>{buttonLabel}</span>
          {!collapsed && hasUpdate && state.version && !isDownloading && !isInstalling && (
            <span className="ml-auto shrink-0 rounded-full bg-primary/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-primary">
              {formatVersionTag(state.version)}
            </span>
          )}
          {(isDownloading || isInstalling) && percent !== null && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-0 bottom-0 left-0 h-0.5 bg-primary/20"
            >
              <span
                className="block h-full bg-primary transition-[width] duration-200"
                style={{ width: `${percent}%` }}
              />
            </span>
          )}
        </button>
      </Dialog.Trigger>

      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/35 backdrop-blur-xs" />
        <Dialog.Content className="almanac-popover fixed top-1/2 left-1/2 z-50 flex w-[min(480px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-dialog border border-line-popover bg-card p-6 shadow-menu focus:outline-none">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span
                aria-hidden="true"
                className={cn(
                  "grid size-9 shrink-0 place-items-center rounded-full border",
                  hasUpdate
                    ? "border-primary/30 bg-primary/12 text-primary"
                    : "border-line-card bg-surface text-muted",
                )}
              >
                {isDownloading || isInstalling || isChecking ? (
                  <Loader2 size={18} className="animate-spin text-primary" />
                ) : hasUpdate ? (
                  <ArrowUpCircle size={18} />
                ) : (
                  <CheckCircle2 size={18} />
                )}
              </span>
              <div className="flex flex-col gap-0.5">
                <Dialog.Title className="font-serif text-section leading-tight">
                  {hasUpdate ? "Update available" : "Software updates"}
                </Dialog.Title>
                <Dialog.Description className="text-xs text-muted">
                  {hasUpdate && state.version
                    ? `${formatVersionTag(state.currentVersion)} → ${formatVersionTag(state.version)}`
                    : `Installed version ${formatVersionTag(state.currentVersion)}`}
                </Dialog.Description>
              </div>
            </div>
            {!isInstalling && (
              <Dialog.Close
                aria-label="Close"
                className="grid size-7 shrink-0 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink"
              >
                <X size={16} aria-hidden="true" />
              </Dialog.Close>
            )}
          </div>

          {/* Status summary */}
          {isInstalling ? (
            <div
              role="status"
              className="flex flex-col gap-2 rounded-control border border-primary/25 bg-primary/10 px-4 py-3 text-sm"
            >
              <p className="font-medium text-ink">Closing local database &amp; installing update…</p>
              <p className="text-xs text-muted">
                Almanac will reopen automatically once the update finishes. Your local database and settings are preserved.
              </p>
            </div>
          ) : isDownloading ? (
            <div role="status" className="flex flex-col gap-2 rounded-control border border-line-card bg-surface px-4 py-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-ink">
                  Downloading {state.version ? formatVersionTag(state.version) : "update"}…
                </span>
                <span className="font-mono text-muted">
                  {percent !== null ? `${percent}%` : "Downloading"}
                  {state.progress && state.progress.downloaded > 0 && (
                    <>
                      {" · "}
                      {formatUpdateBytes(state.progress.downloaded)}
                      {state.progress.total ? ` / ${formatUpdateBytes(state.progress.total)}` : ""}
                    </>
                  )}
                </span>
              </div>
              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent ?? 0}
                className="h-2 w-full overflow-hidden rounded-full bg-line"
              >
                <div
                  className="h-full rounded-full bg-primary transition-[width] duration-200"
                  style={{ width: `${percent ?? 15}%` }}
                />
              </div>
              <p className="text-xs text-muted">
                You can keep working while Almanac downloads in the background.
              </p>
            </div>
          ) : hasUpdate && state.version ? (
            <div className="flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {state.mode === "signed" ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-medium text-emerald-700 dark:text-emerald-300">
                    <ShieldCheck size={13} aria-hidden="true" />
                    Verified signed update
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full border border-line-card bg-surface px-2.5 py-0.5 font-medium text-muted">
                    GitHub Release
                  </span>
                )}
                <a
                  href={releaseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-ink underline underline-offset-2"
                >
                  Release notes
                  <ExternalLink size={12} aria-hidden="true" />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              </div>
              {state.notes && (
                <div className="max-h-44 overflow-y-auto rounded-control border border-line-card bg-surface px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap text-ink">
                  {state.notes}
                </div>
              )}
              <p className="text-xs text-muted">
                Updating replaces the app in place and restarts Almanac automatically. Your local data and settings stay intact.
              </p>
            </div>
          ) : (
            <div
              role="status"
              className="flex flex-col gap-1 rounded-control border border-line-card bg-surface px-4 py-3 text-sm"
            >
              <p className="font-medium text-ink">
                {isChecking
                  ? "Checking GitHub Releases…"
                  : state.status === "error"
                    ? "Couldn't check for updates"
                    : "You're up to date"}
              </p>
              <p className="text-xs text-muted">
                {isChecking
                  ? "Looking for a newer Almanac Desktop release."
                  : state.status === "error"
                    ? (state.error ?? "Check your internet connection and try again.")
                    : `Almanac ${formatVersionTag(state.currentVersion)} is the latest version available.`}
              </p>
            </div>
          )}

          {state.error && hasUpdate && !isDownloading && !isInstalling && (
            <p role="alert" className="rounded-control border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
              {state.error}
            </p>
          )}

          {/* Actions */}
          {!isInstalling && (
            <div className="mt-1 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={isChecking || isDownloading}
                onClick={() => void triggerCheck()}
                className={buttonClassName("secondary", "sm")}
              >
                {isChecking ? "Checking…" : "Check now"}
              </button>
              {hasUpdate && !isDownloading && (
                state.canAutoInstall ? (
                  <button
                    type="button"
                    onClick={() => void triggerInstall()}
                    className={cn(buttonClassName("primary", "sm"), "inline-flex items-center gap-1.5")}
                  >
                    <Download size={14} aria-hidden="true" />
                    Update &amp; Restart
                  </button>
                ) : (
                  <a
                    href={releaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={cn(buttonClassName("primary", "sm"), "inline-flex items-center gap-1.5")}
                  >
                    Download update
                    <ExternalLink size={13} aria-hidden="true" />
                    <span className="sr-only">(opens in a new tab)</span>
                  </a>
                )
              )}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
