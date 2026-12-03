import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { startSession } from "@/lib/auth/session";
import { resetDesktopLaunchTokenForTests } from "@/lib/desktop-bootstrap";

const env = vi.hoisted(() => ({
  DOSSIER_DESKTOP: true as boolean | undefined,
  DOSSIER_DESKTOP_LAUNCH_TOKEN: "a".repeat(64) as string | undefined,
}));

vi.mock("@/lib/env", () => ({ env }));
vi.mock("@/lib/auth/session", () => ({ startSession: vi.fn() }));

const { GET } = await import("./route");

beforeEach(() => {
  env.DOSSIER_DESKTOP = true;
  env.DOSSIER_DESKTOP_LAUNCH_TOKEN = "a".repeat(64);
  resetDesktopLaunchTokenForTests();
  vi.mocked(startSession).mockReset().mockResolvedValue(undefined);
});

describe("GET /api/desktop/session (ADR-005)", () => {
  it("returns 404 outside desktop mode", async () => {
    env.DOSSIER_DESKTOP = undefined;
    const response = await GET(new NextRequest(`http://127.0.0.1:34821/api/desktop/session?token=${"a".repeat(64)}`));
    expect(response.status).toBe(404);
    expect(startSession).not.toHaveBeenCalled();
  });

  it("exchanges a valid one-time launch token for a persistent session and rejects replay", async () => {
    const url = `http://127.0.0.1:34821/api/desktop/session?token=${"a".repeat(64)}`;
    const first = await GET(new NextRequest(url));
    expect(first.status).toBe(307);
    const redirected = new URL(first.headers.get("location")!);
    expect(redirected.pathname).toBe("/");
    expect(redirected.port).toBe("34821");
    expect(startSession).toHaveBeenCalledWith({ persistent: true });

    const replay = await GET(new NextRequest(url));
    expect(replay.status).toBe(403);
    expect(startSession).toHaveBeenCalledTimes(1);
  });

  it("rejects missing or forged launch tokens with 403", async () => {
    const missing = await GET(new NextRequest("http://127.0.0.1:34821/api/desktop/session"));
    expect(missing.status).toBe(403);
    const forged = await GET(new NextRequest(`http://127.0.0.1:34821/api/desktop/session?token=${"b".repeat(64)}`));
    expect(forged.status).toBe(403);
    expect(startSession).not.toHaveBeenCalled();
  });

  it("preserves the 127.0.0.1 Host header even when Next.js rewrites request.url to localhost", async () => {
    const req = new NextRequest(`http://localhost:34821/api/desktop/session?token=${"a".repeat(64)}`, {
      headers: { host: "127.0.0.1:34821" },
    });
    const res = await GET(req);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("http://127.0.0.1:34821/");
  });
});
