import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatUpdateBytes, formatVersionTag, OPEN_UPDATE_DIALOG_EVENT, type DesktopUpdateState } from "@/lib/desktop-updater";

import { SidebarFrame } from "./sidebar-frame";
import { DesktopUpdateButton } from "./update-button";

const baseState: DesktopUpdateState = {
  status: "up-to-date",
  currentVersion: "1.9.2",
  available: false,
  version: null,
  notes: null,
  publishedAt: null,
  releaseUrl: null,
  canAutoInstall: false,
  mode: null,
  progress: null,
  error: null,
  lastCheckedAt: 1_700_000_000_000,
};

const availableState: DesktopUpdateState = {
  ...baseState,
  status: "available",
  available: true,
  version: "1.9.3",
  notes: "- Added Glass UI polish\n- Added 1-click desktop auto-updates",
  releaseUrl: "https://github.com/Arya-shivam/dossier/releases/tag/v1.9.3",
  canAutoInstall: true,
  mode: "signed",
};

describe("DesktopUpdateButton", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders a subtle Updates button without a dot when already up to date", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(baseState), { status: 200, headers: { "content-type": "application/json" } }),
    );

    render(<DesktopUpdateButton currentVersion="1.9.2" initialUpdate={null} />);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/desktop/update", { cache: "no-store" });
    });

    const btn = screen.getByRole("button", { name: "Updates" });
    expect(btn).not.toHaveAttribute("data-update-available");
    expect(screen.queryByTestId("update-available-dot")).not.toBeInTheDocument();
  });

  it("highlights the button with a glowing dot and version pill when an update is available", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(availableState), { status: 200, headers: { "content-type": "application/json" } }),
    );

    render(<DesktopUpdateButton currentVersion="1.9.2" initialUpdate={null} />);

    await waitFor(() => {
      expect(screen.getByTestId("update-available-dot")).toBeInTheDocument();
    });

    const btn = screen.getByRole("button", { name: /Update available/i });
    expect(btn).toHaveAttribute("data-update-available", "true");
    expect(btn).toHaveTextContent("v1.9.3");
  });

  it("keeps the notification dot visible even when the sidebar is collapsed", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(availableState), { status: 200, headers: { "content-type": "application/json" } }),
    );

    render(
      <SidebarFrame initialCollapsed brand={<span>Almanac</span>}>
        <DesktopUpdateButton currentVersion="1.9.2" initialUpdate={null} />
      </SidebarFrame>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("update-available-dot")).toBeInTheDocument();
    });

    expect(screen.getByRole("button", { name: "Update available (v1.9.3)" })).toHaveAttribute(
      "data-update-available",
      "true",
    );
  });

  it("opens the frosted update dialog, displays release notes, and triggers install with live progress", async () => {
    const user = userEvent.setup();
    const downloadingState: DesktopUpdateState = {
      ...availableState,
      status: "downloading",
      progress: { downloaded: 10 * 1024 * 1024, total: 20 * 1024 * 1024, percent: 50 },
    };

    fetchMock
      // Initial mount GET
      .mockResolvedValueOnce(new Response(JSON.stringify(availableState), { status: 200 }))
      // Dialog open GET
      .mockResolvedValueOnce(new Response(JSON.stringify(availableState), { status: 200 }))
      // Install POST
      .mockResolvedValueOnce(new Response(JSON.stringify(downloadingState), { status: 202 }))
      // Subsequent polls
      .mockResolvedValue(new Response(JSON.stringify(downloadingState), { status: 200 }));

    render(<DesktopUpdateButton currentVersion="1.9.2" initialUpdate={null} />);

    await waitFor(() => expect(screen.getByTestId("update-available-dot")).toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: /Update available/i }));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("v1.9.2 → v1.9.3")).toBeInTheDocument();
    expect(screen.getByText("Verified signed update")).toBeInTheDocument();
    expect(screen.getByText(/Added 1-click desktop auto-updates/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Update & Restart/i }));

    await waitFor(() => {
      expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
    });
    expect(screen.getByText(/10\.0 MB \/ 20\.0 MB/)).toBeInTheDocument();
  });

  it("opens the dialog when the System Tray dispatches OPEN_UPDATE_DIALOG_EVENT", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(baseState), { status: 200 }));

    render(<DesktopUpdateButton currentVersion="1.9.2" initialUpdate={null} />);

    window.dispatchEvent(new CustomEvent(OPEN_UPDATE_DIALOG_EVENT));

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
    expect(screen.getByText("You're up to date")).toBeInTheDocument();
  });

  it("formats byte sizes and version tags consistently", () => {
    expect(formatUpdateBytes(0)).toBe("0 B");
    expect(formatUpdateBytes(1536)).toBe("2 KB");
    expect(formatUpdateBytes(18.4 * 1024 * 1024)).toBe("18.4 MB");
    expect(formatVersionTag("1.9.3")).toBe("v1.9.3");
    expect(formatVersionTag("v1.9.3")).toBe("v1.9.3");
  });
});
