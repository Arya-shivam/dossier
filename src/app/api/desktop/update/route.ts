import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { verifySession } from "@/lib/auth/session";
import { isDesktopMode } from "@/lib/desktop-bootstrap";
import type { DesktopUpdateState } from "@/lib/desktop-updater";
import { callDesktopUpdaterControl } from "@/lib/desktop-updater-server";
import { checkForUpdate, latestRelease, updateStatus } from "@/lib/update-check";
import { appVersion } from "@/lib/version";

const NO_STORE = { "cache-control": "private, no-store" } as const;

const postSchema = z.object({
  action: z.enum(["check", "install"]),
});

/**
 * Fallback update snapshot when `DOSSIER_DESKTOP=1` is tested without the Tauri
 * supervisor process (e.g. local Next.js server testing).
 */
function fallbackState(
  overrides: Partial<DesktopUpdateState> = {},
): DesktopUpdateState {
  return {
    status: "idle",
    currentVersion: appVersion,
    available: false,
    version: null,
    notes: null,
    publishedAt: null,
    releaseUrl: null,
    canAutoInstall: false,
    mode: "manual",
    progress: null,
    error: null,
    lastCheckedAt: null,
    ...overrides,
  };
}

/**
 * GET /api/desktop/update (ADR-019)
 *
 * Returns the live native Tauri updater state (cached status, available version,
 * release notes, download progress). Strictly desktop-only & session-protected.
 */
export async function GET(): Promise<Response> {
  if (!isDesktopMode()) {
    return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  }
  await verifySession();

  try {
    const state = await callDesktopUpdaterControl("GET", "/update/status");
    if (state) {
      return NextResponse.json(state, { status: 200, headers: NO_STORE });
    }
    return NextResponse.json(fallbackState(), { status: 200, headers: NO_STORE });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not reach desktop updater.";
    return NextResponse.json(
      fallbackState({ status: "error", error: message }),
      { status: 200, headers: NO_STORE },
    );
  }
}

/**
 * POST /api/desktop/update (ADR-019)
 *
 * Actions:
 *   - `{ action: "check" }`: checks GitHub Releases (`latest.json` + API fallback) now.
 *   - `{ action: "install" }`: starts background download + signature verification +
 *     safe pre-install sidecar/PostgreSQL shutdown + NSIS passive upgrade.
 */
export async function POST(request: NextRequest): Promise<Response> {
  if (!isDesktopMode()) {
    return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  }
  await verifySession();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400, headers: NO_STORE });
  }

  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Unsupported updater action." }, { status: 400, headers: NO_STORE });
  }

  const endpoint = parsed.data.action === "check" ? "/update/check" : "/update/install";

  try {
    const state = await callDesktopUpdaterControl("POST", endpoint);
    if (state) {
      return NextResponse.json(state, {
        status: parsed.data.action === "install" ? 202 : 200,
        headers: NO_STORE,
      });
    }

    // Running with DOSSIER_DESKTOP=1 outside Tauri: fall back to server-side GitHub check.
    if (parsed.data.action === "check") {
      const checked = await checkForUpdate();
      if (checked.status === "newer") {
        return NextResponse.json(
          fallbackState({
            status: "available",
            available: true,
            version: checked.version,
            releaseUrl: checked.url,
            canAutoInstall: false,
            mode: "manual",
            lastCheckedAt: Date.now(),
          }),
          { status: 200, headers: NO_STORE },
        );
      }
      if (checked.status === "latest") {
        return NextResponse.json(
          fallbackState({ status: "up-to-date", lastCheckedAt: Date.now() }),
          { status: 200, headers: NO_STORE },
        );
      }
      const release = await latestRelease();
      const status = updateStatus(release);
      return NextResponse.json(
        fallbackState({
          status: status.status === "unknown" ? "error" : "up-to-date",
          error: status.status === "unknown" ? "Couldn't check for updates right now." : null,
          lastCheckedAt: Date.now(),
        }),
        { status: 200, headers: NO_STORE },
      );
    }

    return NextResponse.json(
      fallbackState({
        status: "error",
        error: "In-app auto-install is only available when running the installed Almanac Desktop app.",
      }),
      { status: 200, headers: NO_STORE },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not reach desktop updater.";
    return NextResponse.json(
      fallbackState({ status: "error", error: message }),
      { status: 200, headers: NO_STORE },
    );
  }
}
