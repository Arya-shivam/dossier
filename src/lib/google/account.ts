import "server-only";

import { prisma } from "@/lib/prisma";
import { decryptSecret, encryptSecret, GOOGLE_TOKEN, SecretUnreadable } from "@/lib/secrets";

import { GoogleError } from "./errors";
import { googleClient, hasScopes, refreshAccessToken, revokeToken, type ScopeGroup } from "./oauth";

// Connected Google accounts (Gmail and Calendar). Supports multiple Gmail accounts;
// access tokens last an hour and are kept in memory keyed by account ID, while
// refresh tokens are stored encrypted in PostgreSQL.

export type GoogleAccountSummary = {
  id: string;
  email: string;
  isPrimary: boolean;
  canSend: boolean;
  canRead: boolean;
  canUseCalendar: boolean;
  lastSyncAt: Date | null;
  syncProblem: string | null;
};

/** What the settings screen and features may know about Google connections: never a token. */
export type GoogleConnection =
  | { status: "not-configured" }
  | { status: "disconnected" }
  | {
      status: "connected";
      id: string;
      email: string;
      canSend: boolean;
      canRead: boolean;
      canUseCalendar: boolean;
      lastSyncAt: Date | null;
      syncProblem: string | null;
      accounts: GoogleAccountSummary[];
    };

/** All connected Google accounts, primary first. */
export async function loadGoogleAccounts() {
  return prisma.googleAccount.findMany({
    orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
  });
}

/** One Google account by id, or the primary (first) connected account. */
export async function loadGoogleAccount(accountId?: string) {
  if (accountId) {
    return prisma.googleAccount.findUnique({ where: { id: accountId } });
  }
  return prisma.googleAccount.findFirst({
    orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
  });
}

function summarize(account: {
  id: string;
  email: string;
  isPrimary: boolean;
  scopes: string;
  lastSyncAt: Date | null;
  syncProblem: string | null;
}): GoogleAccountSummary {
  return {
    id: account.id,
    email: account.email,
    isPrimary: account.isPrimary,
    canSend: hasScopes(account.scopes, "send"),
    canRead: hasScopes(account.scopes, "read"),
    canUseCalendar: hasScopes(account.scopes, "calendar"),
    lastSyncAt: account.lastSyncAt,
    syncProblem: account.syncProblem,
  };
}

export async function googleConnection(): Promise<GoogleConnection> {
  if (!(await googleClient())) return { status: "not-configured" };
  const accounts = await loadGoogleAccounts();
  if (accounts.length === 0) return { status: "disconnected" };
  const summaries = accounts.map(summarize);
  const primary = summaries[0];
  const latestSync = accounts
    .map((a) => a.lastSyncAt)
    .filter((d): d is Date => d !== null)
    .sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  const anyProblem = accounts.find((a) => a.syncProblem)?.syncProblem ?? null;

  return {
    status: "connected",
    id: primary.id,
    email: primary.email,
    canSend: summaries.some((a) => a.canSend),
    canRead: summaries.some((a) => a.canRead),
    canUseCalendar: primary.canUseCalendar,
    lastSyncAt: latestSync,
    syncProblem: anyProblem,
    accounts: summaries,
  };
}

/**
 * Saves or updates a connected Google account after OAuth sign-in.
 * Multiple distinct Gmail addresses are kept side by side; re-connecting an
 * existing address merges its granted scopes and keeps its stored refresh token
 * if Google omits a new one.
 */
export async function saveGoogleAccount({
  email,
  refreshToken,
  scopes,
}: {
  email: string;
  refreshToken: string | undefined;
  scopes: string;
}) {
  const normalized = email.trim().toLowerCase();
  const [existing, count] = await Promise.all([
    prisma.googleAccount.findUnique({ where: { email: normalized } }),
    prisma.googleAccount.count(),
  ]);
  const refreshTokenEnc = refreshToken ? encryptSecret(GOOGLE_TOKEN, refreshToken) : existing?.refreshTokenEnc;
  if (!refreshTokenEnc) {
    throw new GoogleError(
      "rejected",
      "Google didn't give Dossier lasting access. Remove Dossier at myaccount.google.com/permissions and connect again.",
    );
  }
  const merged = existing
    ? [...new Set([...existing.scopes.split(/\s+/), ...scopes.split(/\s+/)])].filter(Boolean).join(" ")
    : scopes;

  const saved = await prisma.googleAccount.upsert({
    where: { email: normalized },
    create: {
      email: normalized,
      isPrimary: count === 0,
      refreshTokenEnc,
      scopes: merged,
    },
    update: {
      refreshTokenEnc,
      scopes: merged,
      syncProblem: null,
    },
  });
  tokens.delete(saved.id);
  return saved;
}

/** Marks one connected Google account as the primary account (for Calendar and default sending). */
export async function setPrimaryGoogleAccount(accountId: string): Promise<void> {
  const target = await prisma.googleAccount.findUnique({ where: { id: accountId } });
  if (!target) throw new GoogleError("unavailable", "That Google account is no longer connected.");
  await prisma.$transaction([
    prisma.googleAccount.updateMany({ where: { isPrimary: true }, data: { isPrimary: false } }),
    prisma.googleAccount.update({ where: { id: accountId }, data: { isPrimary: true } }),
  ]);
}

/**
 * Disconnects one Google account (when `accountId` is given) or all connected
 * Google accounts (when omitted). Revokes tokens at Google; fetched mail stays.
 */
export async function disconnectGoogle(accountId?: string): Promise<void> {
  const targets = accountId
    ? await prisma.googleAccount.findMany({ where: { id: accountId } })
    : await loadGoogleAccounts();
  if (targets.length === 0) return;

  for (const account of targets) {
    try {
      await revokeToken(decryptSecret(GOOGLE_TOKEN, account.refreshTokenEnc));
    } catch (error) {
      if (!(error instanceof SecretUnreadable)) throw error;
    }
    tokens.delete(account.id);
  }

  if (accountId) {
    await prisma.googleAccount.deleteMany({ where: { id: accountId } });
    // Ensure a primary account remains if others are still connected.
    const remaining = await loadGoogleAccounts();
    if (remaining.length > 0 && !remaining.some((a) => a.isPrimary)) {
      await prisma.googleAccount.update({ where: { id: remaining[0].id }, data: { isPrimary: true } });
    }
  } else {
    await prisma.googleAccount.deleteMany();
  }
}

// On globalThis, so the dev server's hot reloads keep them.
const globalForTokens = globalThis as unknown as { googleTokens?: Map<string, { token: string; expires: number }> };
const tokens = (globalForTokens.googleTokens ??= new Map());

/** A valid access token for a connected account (or primary when omitted), refreshed when expiring. */
export async function accessToken(group: ScopeGroup, signal?: AbortSignal, accountId?: string): Promise<string> {
  const account = await loadGoogleAccount(accountId);
  if (!account) throw new GoogleError("not-connected", "Connect your Google account in Settings → Google first.");
  if (!hasScopes(account.scopes, group)) {
    throw new GoogleError("scope", `Dossier doesn't have that permission yet for ${account.email}. Allow it in Settings → Google.`);
  }
  const cached = tokens.get(account.id);
  if (cached && cached.expires > Date.now() + 60_000) return cached.token;
  let refreshToken: string;
  try {
    refreshToken = decryptSecret(GOOGLE_TOKEN, account.refreshTokenEnc);
  } catch {
    throw new GoogleError("revoked", "The saved Google access can't be read, probably since DOSSIER_SECRET changed. Connect your Google account again.");
  }
  const answer = await refreshAccessToken(refreshToken, signal);
  tokens.set(account.id, { token: answer.access_token, expires: Date.now() + answer.expires_in * 1000 });
  return answer.access_token;
}

const MAX_BYTES = 30 * 1024 * 1024;
const TRANSIENT_RATE_LIMIT_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "backendError"]);
const QUOTA_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "dailyLimitExceeded"]);
const MAX_RATE_LIMIT_RETRIES = 3;

type GoogleErrorPayload = {
  error?: {
    status?: string;
    message?: string;
    errors?: { reason?: string; message?: string }[];
  };
};

/** Extracts Google's structured error reason (e.g. `userRateLimitExceeded` vs `insufficientPermissions`). */
export function parseGoogleErrorReason(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const err = (payload as GoogleErrorPayload).error;
  if (!err || typeof err !== "object") return null;
  const firstReason = err.errors?.find((entry) => typeof entry?.reason === "string" && entry.reason.trim())?.reason?.trim();
  if (firstReason) return firstReason;
  if (typeof err.status === "string" && err.status.trim()) return err.status.trim();
  return null;
}

/** True when a 403/429 response is a transient per-user burst limit that should back off and retry. */
export function isTransientGoogleRateLimit(status: number, reason: string | null): boolean {
  if (status === 429) return true;
  if (status === 403 && reason) {
    return TRANSIENT_RATE_LIMIT_REASONS.has(reason) || reason === "RESOURCE_EXHAUSTED";
  }
  return false;
}

function retryDelayMs(attempt: number, retryAfterHeader: string | null): number {
  const parsedSeconds = retryAfterHeader ? Number(retryAfterHeader) : Number.NaN;
  if (Number.isFinite(parsedSeconds) && parsedSeconds > 0) {
    return Math.min(parsedSeconds * 1000, 10_000);
  }
  // Exponential backoff (500ms, 1000ms, 2000ms) + random jitter (0..250ms) to avoid synchronized bursts.
  const base = 500 * 2 ** attempt;
  const jitter = Math.floor(Math.random() * 250);
  return base + jitter;
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Calls a Google API with the specified (or primary) account's token and returns its JSON.
 * Retries transient GET rate-limit responses (429 and 403 userRateLimitExceeded/rateLimitExceeded)
 * with exponential backoff + jitter so bursty Gmail syncs don't misreport quota throttling as
 * missing OAuth permissions. Tokens never reach a message or the log.
 */
export async function googleFetch<T = unknown>(
  group: ScopeGroup,
  url: string | URL,
  {
    method = "GET",
    body,
    signal,
    accountId,
    retryBaseMs,
  }: { method?: string; body?: unknown; signal?: AbortSignal; accountId?: string; retryBaseMs?: number } = {},
): Promise<T> {
  const account = await loadGoogleAccount(accountId);
  if (!account) throw new GoogleError("not-connected", "Connect your Google account in Settings → Google first.");
  const token = await accessToken(group, signal, account.id);
  const path = new URL(url).pathname;
  const isRetryableMethod = method.toUpperCase() === "GET";

  for (let attempt = 0; ; attempt++) {
    const timeout = AbortSignal.timeout(30_000);
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        cache: "no-store",
      });
    } catch {
      throw new GoogleError("unavailable", "Couldn't reach Google. Try again in a moment.");
    }

    if (response.status === 401) {
      tokens.delete(account.id);
      throw new GoogleError("revoked", `Google no longer accepts Dossier's access for ${account.email}. Connect it again.`, `${path}: 401`);
    }

    if (response.status === 403 || response.status === 429) {
      const errorPayload = await response.json().catch(() => null);
      const reason = parseGoogleErrorReason(errorPayload);
      const detail = reason ? `${path}: ${response.status} (${reason})` : `${path}: ${response.status}`;

      if (isRetryableMethod && isTransientGoogleRateLimit(response.status, reason) && attempt < MAX_RATE_LIMIT_RETRIES) {
        const delay =
          retryBaseMs !== undefined ? retryBaseMs * 2 ** attempt : retryDelayMs(attempt, response.headers.get("retry-after"));
        try {
          await sleepWithSignal(delay, signal);
        } catch {
          throw new GoogleError("unavailable", "Couldn't reach Google. Try again in a moment.");
        }
        continue;
      }

      if (response.status === 429 || (reason && (QUOTA_REASONS.has(reason) || reason === "RESOURCE_EXHAUSTED"))) {
        throw new GoogleError("quota", "Google asks Dossier to slow down. Try again in a few minutes.", detail, response.status);
      }
      throw new GoogleError("scope", "Google refused that. Check the permissions in Settings → Google.", detail, response.status);
    }

    if (response.status === 404 || response.status === 410) {
      throw new GoogleError("unavailable", "Google couldn't find that. It may have been deleted.", `${path}: ${response.status}`, response.status);
    }
    if (!response.ok) {
      throw new GoogleError("unavailable", "Google had a problem with that. Try again in a moment.", `${path}: HTTP ${response.status}`, response.status);
    }
    if (response.status === 204) return undefined as T;
    const length = Number(response.headers.get("content-length") ?? 0);
    if (length > MAX_BYTES) throw new GoogleError("unavailable", "Google's answer was too big.", `${path}: ${length} bytes`);
    return (await response.json()) as T;
  }
}
