import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockAccount = vi.hoisted(() => ({
  id: "acct-1",
  email: "user@gmail.com",
  isPrimary: true,
  refreshTokenEnc: "enc",
  scopes: "openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send",
  historyId: null,
  lastSyncAt: null,
  syncProblem: null,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    googleAccount: {
      findUnique: vi.fn(async () => mockAccount),
      findFirst: vi.fn(async () => mockAccount),
    },
  },
}));
vi.mock("@/lib/secrets", () => ({
  GOOGLE_TOKEN: { purpose: "google-token-encryption", associatedData: "dossier google token v1" },
  SecretUnreadable: class SecretUnreadable extends Error {},
  decryptSecret: vi.fn(() => "refresh-token"),
  encryptSecret: vi.fn(() => "enc"),
}));
vi.mock("./oauth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./oauth")>();
  return {
    ...actual,
    refreshAccessToken: vi.fn(async () => ({ access_token: "fresh-token", expires_in: 3600, scope: mockAccount.scopes })),
  };
});

import { googleFetch, isTransientGoogleRateLimit, parseGoogleErrorReason } from "./account";
import { GoogleError } from "./errors";

describe("Google API error classification & backoff", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("extracts structured error reasons from Google API responses", () => {
    expect(
      parseGoogleErrorReason({
        error: { code: 403, status: "PERMISSION_DENIED", errors: [{ reason: "userRateLimitExceeded" }] },
      }),
    ).toBe("userRateLimitExceeded");
    expect(parseGoogleErrorReason({ error: { status: "RESOURCE_EXHAUSTED" } })).toBe("RESOURCE_EXHAUSTED");
    expect(parseGoogleErrorReason(null)).toBeNull();
  });

  it("distinguishes transient rate limits from permission errors", () => {
    expect(isTransientGoogleRateLimit(403, "userRateLimitExceeded")).toBe(true);
    expect(isTransientGoogleRateLimit(403, "rateLimitExceeded")).toBe(true);
    expect(isTransientGoogleRateLimit(429, null)).toBe(true);
    expect(isTransientGoogleRateLimit(403, "insufficientPermissions")).toBe(false);
    expect(isTransientGoogleRateLimit(403, "dailyLimitExceeded")).toBe(false);
  });

  it("retries transient 403 userRateLimitExceeded on GET and succeeds when Google recovers", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls++;
        if (calls < 3) {
          return new Response(
            JSON.stringify({ error: { code: 403, errors: [{ reason: "userRateLimitExceeded", message: "Rate limit" }] } }),
            { status: 403, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ id: "msg-1" }), { status: 200, headers: { "content-type": "application/json" } });
      }),
    );

    const data = await googleFetch<{ id: string }>("read", "https://gmail.googleapis.com/gmail/v1/users/me/messages/msg-1", {
      retryBaseMs: 1,
    });
    expect(data).toEqual({ id: "msg-1" });
    expect(calls).toBe(3);
  });

  it("maps exhausted 403 userRateLimitExceeded to a quota GoogleError instead of a scope error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ error: { code: 403, errors: [{ reason: "userRateLimitExceeded" }] } }), {
          status: 403,
          headers: { "content-type": "application/json" },
        }),
      ),
    );

    await expect(
      googleFetch("read", "https://gmail.googleapis.com/gmail/v1/users/me/messages/msg-1", { retryBaseMs: 1 }),
    ).rejects.toMatchObject({
      name: "GoogleError",
      problem: "quota",
      detail: "/gmail/v1/users/me/messages/msg-1: 403 (userRateLimitExceeded)",
    } satisfies Partial<GoogleError>);
  });

  it("does not retry non-idempotent POST requests on 403 and preserves genuine permission errors", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ error: { code: 403, errors: [{ reason: "insufficientPermissions" }] } }), {
        status: 403,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      googleFetch("send", "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        method: "POST",
        body: { raw: "abc" },
        retryBaseMs: 1,
      }),
    ).rejects.toMatchObject({
      problem: "scope",
      detail: "/gmail/v1/users/me/messages/send: 403 (insufficientPermissions)",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
