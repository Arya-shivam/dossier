import "server-only";

import type { DesktopUpdateState } from "@/lib/desktop-updater";
import { env } from "@/lib/env";

const CONTROL_TIMEOUT_MS = 15_000;

/**
 * Calls the Tauri supervisor's ephemeral loopback control bridge (`127.0.0.1:<port>`)
 * using the 256-bit bearer token injected into the Next.js sidecar environment (ADR-019).
 *
 * Returns `null` when running outside the Tauri desktop shell (e.g. web/Docker or dev without Tauri).
 */
export async function callDesktopUpdaterControl(
  method: "GET" | "POST",
  path: "/update/status" | "/update/check" | "/update/install",
): Promise<DesktopUpdateState | null> {
  const port = env.DOSSIER_DESKTOP_CONTROL_PORT;
  const token = env.DOSSIER_DESKTOP_CONTROL_TOKEN;
  if (!env.DOSSIER_DESKTOP || !port || !token) {
    return null;
  }

  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(CONTROL_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`Desktop updater bridge returned HTTP ${response.status}.`);
  }

  return (await response.json()) as DesktopUpdateState;
}
