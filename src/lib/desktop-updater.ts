// Shared client/server types and formatting helpers for Almanac Desktop's
// native in-app updater (ADR-019). Safe to import from client components.

export type DesktopUpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "up-to-date"
  | "downloading"
  | "installing"
  | "error";

export type DesktopUpdateMode = "signed" | "installer" | "manual";

export type DesktopUpdateProgress = {
  downloaded: number;
  total: number | null;
  percent: number | null;
};

export type DesktopUpdateState = {
  status: DesktopUpdateStatus;
  currentVersion: string;
  available: boolean;
  version: string | null;
  notes: string | null;
  publishedAt: string | null;
  releaseUrl: string | null;
  canAutoInstall: boolean;
  mode: DesktopUpdateMode | null;
  progress: DesktopUpdateProgress | null;
  error: string | null;
  lastCheckedAt: number | null;
};

/** Custom window event fired by the System Tray or Settings -> About to open the Update Dialog. */
export const OPEN_UPDATE_DIALOG_EVENT = "almanac:open-update-dialog";

/** Dispatches the event that opens the Sidebar's frosted Update Dialog. */
export function requestOpenUpdateDialog(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(OPEN_UPDATE_DIALOG_EVENT));
  }
}

/** Human-readable byte formatter for download progress (e.g. "18.4 MB"). */
export function formatUpdateBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"] as const;
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const decimals = index >= 2 ? 1 : 0;
  return `${value.toFixed(decimals)} ${units[index]}`;
}

/** True while an update check, download, or install is actively in progress. */
export function isUpdateBusy(status: DesktopUpdateStatus): boolean {
  return status === "checking" || status === "downloading" || status === "installing";
}

/** Formats a release version consistently with a single leading "v" (e.g. "v1.9.3"). */
export function formatVersionTag(version: string): string {
  return `v${version.trim().replace(/^v/i, "")}`;
}
