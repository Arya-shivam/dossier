import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { verifySession } from "@/lib/auth/session";
import { callDesktopUpdaterControl } from "@/lib/desktop-updater-server";

const desktopState = vi.hoisted(() => ({ enabled: true }));

vi.mock("@/lib/desktop-bootstrap", () => ({
  isDesktopMode: () => desktopState.enabled,
}));
vi.mock("@/lib/auth/session", () => ({
  verifySession: vi.fn(),
}));
vi.mock("@/lib/desktop-updater-server", () => ({
  callDesktopUpdaterControl: vi.fn(),
}));
vi.mock("@/lib/update-check", () => ({
  checkForUpdate: vi.fn(async () => ({ status: "latest", version: "1.9.2" })),
  latestRelease: vi.fn(async () => null),
  updateStatus: vi.fn(() => ({ status: "unknown" })),
}));

const { GET, POST } = await import("./route");

const sampleUpdate = {
  status: "available" as const,
  currentVersion: "1.9.2",
  available: true,
  version: "1.9.3",
  notes: "New release notes",
  publishedAt: "2026-12-07T00:00:00Z",
  releaseUrl: "https://github.com/Arya-shivam/dossier/releases/tag/v1.9.3",
  canAutoInstall: true,
  mode: "signed" as const,
  progress: null,
  error: null,
  lastCheckedAt: 1_700_000_000_000,
};

beforeEach(() => {
  desktopState.enabled = true;
  vi.mocked(verifySession).mockReset().mockResolvedValue(undefined as never);
  vi.mocked(callDesktopUpdaterControl).mockReset();
});

describe("/api/desktop/update (ADR-019)", () => {
  it("returns 404 outside desktop mode for GET and POST", async () => {
    desktopState.enabled = false;
    const getRes = await GET();
    expect(getRes.status).toBe(404);
    const postRes = await POST(
      new NextRequest("http://127.0.0.1:34821/api/desktop/update", {
        method: "POST",
        body: JSON.stringify({ action: "check" }),
      }),
    );
    expect(postRes.status).toBe(404);
    expect(verifySession).not.toHaveBeenCalled();
  });

  it("proxies GET /update/status from the Tauri loopback control bridge", async () => {
    vi.mocked(callDesktopUpdaterControl).mockResolvedValueOnce(sampleUpdate);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(verifySession).toHaveBeenCalledTimes(1);
    expect(callDesktopUpdaterControl).toHaveBeenCalledWith("GET", "/update/status");
    expect(await res.json()).toEqual(sampleUpdate);
  });

  it("proxies POST check and install actions with proper status codes", async () => {
    vi.mocked(callDesktopUpdaterControl).mockResolvedValueOnce(sampleUpdate);
    const checkRes = await POST(
      new NextRequest("http://127.0.0.1:34821/api/desktop/update", {
        method: "POST",
        body: JSON.stringify({ action: "check" }),
      }),
    );
    expect(checkRes.status).toBe(200);
    expect(callDesktopUpdaterControl).toHaveBeenCalledWith("POST", "/update/check");

    vi.mocked(callDesktopUpdaterControl).mockResolvedValueOnce({
      ...sampleUpdate,
      status: "downloading",
      progress: { downloaded: 0, total: null, percent: 0 },
    });
    const installRes = await POST(
      new NextRequest("http://127.0.0.1:34821/api/desktop/update", {
        method: "POST",
        body: JSON.stringify({ action: "install" }),
      }),
    );
    expect(installRes.status).toBe(202);
    expect(callDesktopUpdaterControl).toHaveBeenCalledWith("POST", "/update/install");
  });

  it("rejects invalid actions with 400", async () => {
    const res = await POST(
      new NextRequest("http://127.0.0.1:34821/api/desktop/update", {
        method: "POST",
        body: JSON.stringify({ action: "exec" }),
      }),
    );
    expect(res.status).toBe(400);
    expect(callDesktopUpdaterControl).not.toHaveBeenCalled();
  });
});
