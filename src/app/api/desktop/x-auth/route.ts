import { revalidatePath } from "next/cache";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { verifySession } from "@/lib/auth/session";
import { isDesktopMode } from "@/lib/desktop-bootstrap";
import {
  consumeAndSaveDesktopXAuth,
  disconnectDesktopX,
  getDesktopXAuthStatus,
  hasDesktopXAuthBridge,
  startDesktopXConnect,
} from "@/lib/desktop-x-auth";

const NO_STORE = { "cache-control": "private, no-store" } as const;

const postSchema = z.object({
  action: z.enum(["connect", "disconnect"]),
});

/**
 * GET /api/desktop/x-auth
 *
 * Polls the native Tauri WebView2 X sign-in flow. When Tauri captures `ct0` + `auth_token`,
 * this route immediately consumes & encrypts them into PostgreSQL server-side and returns
 * `{ status: "connected" }` — raw cookies NEVER reach the browser.
 */
export async function GET(): Promise<Response> {
  if (!isDesktopMode()) {
    return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  }
  await verifySession();

  if (!hasDesktopXAuthBridge()) {
    return NextResponse.json(
      { status: "error", error: "Desktop X sign-in is only available inside the Almanac Desktop app." },
      { status: 200, headers: NO_STORE },
    );
  }

  try {
    const snap = await getDesktopXAuthStatus();
    if (!snap) {
      return NextResponse.json({ status: "idle", error: null }, { status: 200, headers: NO_STORE });
    }

    if (snap.status === "captured") {
      const saved = await consumeAndSaveDesktopXAuth();
      if (saved.connected) {
        revalidatePath("/bookmarks");
        revalidatePath("/settings");
        return NextResponse.json({ status: "connected", error: null }, { status: 200, headers: NO_STORE });
      }
      return NextResponse.json(
        { status: "error", error: saved.error ?? "Could not save X session cookies." },
        { status: 200, headers: NO_STORE },
      );
    }

    return NextResponse.json({ status: snap.status, error: snap.error }, { status: 200, headers: NO_STORE });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not check X sign-in status.";
    return NextResponse.json({ status: "error", error: message }, { status: 200, headers: NO_STORE });
  }
}

/**
 * POST /api/desktop/x-auth
 *
 * Actions:
 *   - `{ action: "connect" }`: opens the native Almanac WebView2 X login window.
 *   - `{ action: "disconnect" }`: clears saved X cookies from DB and WebView2.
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
    return NextResponse.json({ error: "Unsupported X auth action." }, { status: 400, headers: NO_STORE });
  }

  if (parsed.data.action === "disconnect") {
    await disconnectDesktopX();
    revalidatePath("/bookmarks");
    revalidatePath("/settings");
    return NextResponse.json({ status: "disconnected", error: null }, { status: 200, headers: NO_STORE });
  }

  if (!hasDesktopXAuthBridge()) {
    return NextResponse.json(
      { status: "error", error: "One-click Connect X requires the Almanac Desktop app." },
      { status: 200, headers: NO_STORE },
    );
  }

  try {
    const snap = await startDesktopXConnect();
    if (!snap) {
      return NextResponse.json(
        { status: "error", error: "Could not open X sign-in window." },
        { status: 200, headers: NO_STORE },
      );
    }
    return NextResponse.json({ status: snap.status, error: snap.error }, { status: 200, headers: NO_STORE });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not start X sign-in.";
    return NextResponse.json({ status: "error", error: message }, { status: 200, headers: NO_STORE });
  }
}
