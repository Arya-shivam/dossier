import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { copyText } from "@/lib/copy-text";

import { disconnectClaude, setConnector } from "./actions";
import { ConnectorSection } from "./connector-section";

vi.mock("./actions", () => ({
  setConnector: vi.fn(async ({ on }: { on: boolean }) => ({ ok: true, data: { on } })),
  disconnectClaude: vi.fn(async () => ({ ok: true, data: null, toast: "Claude is disconnected." })),
}));
vi.mock("@/components/toast", () => ({ toast: vi.fn(), toastResult: (result: unknown) => result }));
vi.mock("@/lib/copy-text", () => ({ copyText: vi.fn(async () => true) }));

const ADDRESS = "https://dossier.example/api/mcp";

beforeEach(() => vi.clearAllMocks());

describe("Settings → Claude connector (#221)", () => {
  it("is off until it's turned on, and then shows the address to add in Claude", async () => {
    const user = userEvent.setup();
    render(<ConnectorSection initial={{ on: false }} address={ADDRESS} />);
    const toggle = screen.getByRole("switch");
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByText(ADDRESS)).not.toBeInTheDocument();

    await user.click(toggle);
    expect(setConnector).toHaveBeenCalledWith({ on: true });
    expect(screen.getByText(ADDRESS)).toBeInTheDocument();
    // A public HTTPS address needs no warning.
    expect(screen.queryByRole("note")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(copyText).toHaveBeenCalledWith(ADDRESS);
  });

  it("turns it off again, and puts the switch back when that fails", async () => {
    const user = userEvent.setup();
    render(<ConnectorSection initial={{ on: true }} address={ADDRESS} />);
    vi.mocked(setConnector).mockResolvedValueOnce({ ok: false, error: "Something went wrong on the server. Please try again." });
    await user.click(screen.getByRole("switch"));
    expect(setConnector).toHaveBeenCalledWith({ on: false });
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "true");
  });


  it("disconnects Claude", async () => {
    const user = userEvent.setup();
    render(<ConnectorSection initial={{ on: true }} address={ADDRESS} />);
    await user.click(screen.getByRole("button", { name: "Disconnect all assistants" }));
    expect(disconnectClaude).toHaveBeenCalledWith({});
  });
});
