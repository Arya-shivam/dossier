import "server-only";

import { env } from "@/lib/env";
import { encryptSecret, X_COOKIE_AUTH_TOKEN, X_COOKIE_CT0 } from "@/lib/secrets";
import { saveSettings } from "@/lib/settings-data";

const CONTROL_TIMEOUT_MS = 10_000;

export type DesktopXAuthStatus = "idle" | "waiting" | "captured" | "cancelled" | "error";

export type DesktopXAuthStatusResponse = {
  status: DesktopXAuthStatus;
  error: string | null;
};

type DesktopXAuthConsumeResponse = {
  status: DesktopXAuthStatus;
  ct0: string | null;
  authToken: string | null;
  error: string | null;
};

type DesktopXAuthCookiesResponse = {
  ct0: string | null;
  authToken: string | null;
};

export function hasDesktopXAuthBridge(): boolean {
  return Boolean(env.DOSSIER_DESKTOP && env.DOSSIER_DESKTOP_CONTROL_PORT && env.DOSSIER_DESKTOP_CONTROL_TOKEN);
}

async function callDesktopXAuthControl<T>(
  method: "GET" | "POST",
  path: "/x-auth/status" | "/x-auth/connect" | "/x-auth/consume" | "/x-auth/cookies" | "/x-auth/disconnect",
): Promise<T | null> {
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
    throw new Error(`Desktop X auth bridge returned HTTP ${response.status}.`);
  }

  return (await response.json()) as T;
}

/** Opens (or focuses) the native Almanac X login window. */
export async function startDesktopXConnect(): Promise<DesktopXAuthStatusResponse | null> {
  return callDesktopXAuthControl<DesktopXAuthStatusResponse>("POST", "/x-auth/connect");
}

/** Polls the native X login flow status without exposing cookies. */
export async function getDesktopXAuthStatus(): Promise<DesktopXAuthStatusResponse | null> {
  return callDesktopXAuthControl<DesktopXAuthStatusResponse>("GET", "/x-auth/status");
}

/** Encrypts and persists `(ct0, authToken)` into Setting (AES-256-GCM, excluded from exports). */
export async function persistEncryptedXCookies(ct0: string, authToken: string): Promise<void> {
  await saveSettings({
    xCookieCt0Enc: encryptSecret(X_COOKIE_CT0, ct0.trim()),
    xCookieAuthTokenEnc: encryptSecret(X_COOKIE_AUTH_TOKEN, authToken.trim()),
  });
}

/**
 * Consumes freshly captured X cookies from Tauri RAM (one-time read) and immediately
 * encrypts + persists them in PostgreSQL. Never returns raw cookie values to the client.
 */
export async function consumeAndSaveDesktopXAuth(): Promise<{
  connected: boolean;
  status: DesktopXAuthStatus;
  error: string | null;
}> {
  const consumed = await callDesktopXAuthControl<DesktopXAuthConsumeResponse>("POST", "/x-auth/consume");
  if (!consumed) {
    return { connected: false, status: "idle", error: "Desktop X auth bridge unavailable." };
  }
  const ct0 = consumed.ct0?.trim() ?? "";
  const authToken = consumed.authToken?.trim() ?? "";
  if (consumed.status === "captured" && ct0 && authToken) {
    await persistEncryptedXCookies(ct0, authToken);
    return { connected: true, status: "captured", error: null };
  }
  return { connected: false, status: consumed.status, error: consumed.error };
}

/**
 * Silently reads persisted X session cookies from Almanac's WebView2 cookie jar
 * (zero popup) and refreshes the encrypted DB copy if found.
 */
export async function tryReadDesktopXCookies(): Promise<{ ct0: string; authToken: string } | null> {
  try {
    const res = await callDesktopXAuthControl<DesktopXAuthCookiesResponse>("GET", "/x-auth/cookies");
    const ct0 = res?.ct0?.trim() ?? "";
    const authToken = res?.authToken?.trim() ?? "";
    if (!ct0 || !authToken) return null;
    await persistEncryptedXCookies(ct0, authToken).catch(() => {});
    return { ct0, authToken };
  } catch {
    return null;
  }
}

/** Clears saved X session cookies from both PostgreSQL and Almanac's WebView2 cookie jar. */
export async function disconnectDesktopX(): Promise<void> {
  await saveSettings({
    xCookieCt0Enc: null,
    xCookieAuthTokenEnc: null,
  });
  await callDesktopXAuthControl<DesktopXAuthStatusResponse>("POST", "/x-auth/disconnect").catch(() => null);
}
