import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ExternalOpportunity } from "@/lib/opportunities-data";

import { changeOpportunityCategory, dismissOpportunity } from "./actions";
import { OpportunitiesScreen } from "./opportunities-screen";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => null }));
vi.mock("@/components/toast", () => ({ toastResult: (result: unknown) => result }));
vi.mock("./actions", () => ({
  changeOpportunityCategory: vi.fn(async () => ({ ok: true, data: null })),
  dismissOpportunity: vi.fn(async () => ({ ok: true, data: null })),
}));

const first: ExternalOpportunity = {
  id: "posting-1", title: "Platform engineer", company: "Ledgerly", place: "Remote",
  description: "We are hiring a TypeScript engineer. Apply using our form.", applicationId: null,
  opportunity: {
    version: 1, postId: "123", roleKey: "platform-engineer", sourceUrl: "https://x.com/i/web/status/123",
    author: "@ledgerly", capturedAt: "2026-10-28T12:00:00.000Z", category: "relevant", matchedSkills: ["TypeScript"],
    targets: [{ kind: "form", url: "https://forms.example.com/platform" }, { kind: "email", address: "hiring@ledgerly.example" }],
    submissionMode: "manual",
  },
};
const second: ExternalOpportunity = {
  ...first, id: "posting-2", title: "Product designer", applicationId: "application-2",
  opportunity: { ...first.opportunity, roleKey: "product-designer", category: "possible", matchedSkills: [], targets: [] },
};

beforeEach(() => vi.clearAllMocks());

describe("imported opportunities", () => {
  it("groups companies and links to the real application or the saved posting", () => {
    render(<OpportunitiesScreen opportunities={[first, second]} />);
    expect(screen.getAllByRole("heading", { name: "Ledgerly" })).toHaveLength(1);
    expect(screen.getByText("2 opportunities · 1 company")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start application →" })).toHaveAttribute("href", "/new?posting=posting-1");
    expect(screen.getByRole("link", { name: "Open application" })).toHaveAttribute("href", "/applications/application-2");
    expect(screen.getAllByText("Manual")).toHaveLength(2);
  });

  it("keeps source evidence separate from destinations and preserves the snapshot", async () => {
    const user = userEvent.setup();
    render(<OpportunitiesScreen opportunities={[first]} />);
    expect(screen.getByRole("link", { name: /View on X/ })).toHaveAttribute("href", first.opportunity.sourceUrl);
    expect(screen.getByRole("link", { name: /Application form/ })).toHaveAttribute("href", "https://forms.example.com/platform");
    expect(screen.getByRole("link", { name: /Email · hiring/ })).toHaveAttribute("href", "mailto:hiring%40ledgerly.example");
    expect(screen.getByText("Matched skills").parentElement).toHaveTextContent("TypeScript");
    await user.click(screen.getByText("Captured posting snapshot"));
    expect(screen.getByText(first.description)).toBeVisible();
    expect(screen.getByText(/Saved evidence, not a live vacancy check/)).toBeVisible();
  });

  it("filters categories and updates the visible counts", async () => {
    const user = userEvent.setup();
    render(<OpportunitiesScreen opportunities={[first, second]} />);
    await user.selectOptions(screen.getAllByRole("combobox", { name: "Category" })[0], "possible");
    expect(screen.queryByRole("heading", { name: first.title })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: second.title })).toBeInTheDocument();
    expect(screen.getByText("1 opportunity · 1 company")).toBeInTheDocument();
    await user.selectOptions(screen.getAllByRole("combobox", { name: "Category" })[0], "other");
    expect(screen.getByText(/No saved opportunities in this category/)).toBeInTheDocument();
  });

  it("saves category edits and dismissals through authenticated actions", async () => {
    const user = userEvent.setup();
    render(<OpportunitiesScreen opportunities={[first]} />);
    const row = within(screen.getByRole("listitem", { name: first.title }));
    await user.selectOptions(row.getByRole("combobox", { name: "Category" }), "other");
    await waitFor(() => expect(changeOpportunityCategory).toHaveBeenCalledWith({ id: first.id, category: "other" }));
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
    await user.click(row.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(dismissOpportunity).toHaveBeenCalledWith({ id: first.id }));
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(2));
  });

});
