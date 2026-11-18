import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DiscoveredOpportunity } from "@/lib/discovery";
import type { MonidJobsSearch } from "@/lib/monid-job-search";

import { getMonidQuote, runMonidSearch, saveMonidOpportunity } from "./monid-actions";
import { MonidJobsScreen } from "./monid-jobs-screen";

vi.mock("next/link", () => ({ default: ({ href, ...props }: ComponentProps<"a">) => <a href={href} {...props} /> }));
vi.mock("@/components/toast", () => ({ toastResult: (result: unknown) => result }));
vi.mock("./monid-actions", () => ({ getMonidQuote: vi.fn(), runMonidSearch: vi.fn(), saveMonidOpportunity: vi.fn() }));

const opportunity: DiscoveredOpportunity = {
  source: "greenhouse", externalId: "https://boards.greenhouse.io/river/jobs/123",
  sourceUrl: "https://boards.greenhouse.io/river/jobs/123", evidenceKind: "search-result",
  text: "Backend engineer at River. Remote. An indexed excerpt only.", author: "boards.greenhouse.io",
  title: "Backend engineer", company: "River", location: "Remote",
  targets: [{ kind: "careers", url: "https://boards.greenhouse.io/river/jobs/123#app" }],
};
const searchResult = (extra: Partial<MonidJobsSearch> = {}): MonidJobsSearch => ({
  posts: [opportunity], runs: [{ source: "greenhouse", runId: "run-greenhouse", costUsd: 0.00015, quotedCostUsd: 0.00015 }],
  costUsd: 0.00015, quotedCostUsd: 0.01463, costIncomplete: false, ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getMonidQuote).mockResolvedValue({ ok: true, data: {
    runs: [{ source: "x", quotedCostUsd: 0.0011 }, { source: "linkedin", quotedCostUsd: 0.011 }, { source: "indeed", quotedCostUsd: 0.00178 },
      ...(["careers", "greenhouse", "lever", "ashby", "job-portal"] as const).map((source) => ({ source, quotedCostUsd: 0.00015 }))],
    quotedCostUsd: 0.01463, ready: true, runsPerDay: 5, dailyCostUsd: 0.07315,
  } });
  vi.mocked(runMonidSearch).mockResolvedValue({ ok: true, data: searchResult() });
  vi.mocked(saveMonidOpportunity).mockResolvedValue({ ok: true, data: { postingId: "saved-role", dismissed: false } });
});

async function quoteSearch(user: UserEvent) {
  await user.type(screen.getByRole("textbox", { name: "Keywords" }), "backend engineer");
  await user.click(screen.getByRole("button", { name: "Get current price · free" }));
  return screen.findByRole("button", { name: "Approve $0.01463 USD and search" });
}

async function runSearch(user: UserEvent) {
  await user.click(await quoteSearch(user));
  await screen.findByRole("heading", { name: "Opportunities to review" });
}

describe("Monid multi-source job review", () => {
  it("selects every channel and requires a free current quote before explicit paid approval", async () => {
    const user = userEvent.setup();
    render(<MonidJobsScreen configured />);
    await user.type(screen.getByRole("textbox", { name: "Location (optional)" }), "London");
    await user.type(screen.getByRole("textbox", { name: "Country (optional)" }), "UK");
    const approve = await quoteSearch(user);
    expect(runMonidSearch).not.toHaveBeenCalled();
    const price = screen.getByRole("region", { name: "Current Monid price" });
    expect(within(price).getByText("$0.07315 USD/day")).toBeInTheDocument();
    await user.click(approve);
    await screen.findByRole("heading", { name: "Opportunities to review" });
    expect(screen.queryByRole("button", { name: /Approve/ })).not.toBeInTheDocument();
    expect(saveMonidOpportunity).not.toHaveBeenCalled();
  });

  it("invalidates cost approval when the search scope changes", async () => {
    const user = userEvent.setup();
    render(<MonidJobsScreen configured />);
    await quoteSearch(user);
    await user.click(screen.getAllByRole("checkbox")[0]);
    expect(screen.queryByRole("region", { name: "Current Monid price" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Approve/ })).not.toBeInTheDocument();
    expect(runMonidSearch).not.toHaveBeenCalled();
  });

  it("shows actual source and partial evidence separately from destinations and saves reviewed provider facts", async () => {
    const user = userEvent.setup();
    render(<MonidJobsScreen configured />);
    await runSearch(user);
    const article = screen.getByRole("article", { name: "Backend engineer" });
    expect(within(article).getByText("Greenhouse", { exact: true })).toBeInTheDocument();
    expect(within(article).getByText("Indexed snippet · partial evidence")).toBeInTheDocument();
    expect(within(article).getByRole("link", { name: /View source on Greenhouse/ })).toHaveAttribute("href", opportunity.sourceUrl);
    expect(within(article).getByRole("link", { name: /Application link/ })).toHaveAttribute("href", "https://boards.greenhouse.io/river/jobs/123#app");
    const role = within(article).getByRole("form", { name: "Review role: Backend engineer" });
    expect(within(role).getByLabelText("Company (optional)")).toHaveValue("River");
    expect(within(role).getByLabelText("Location (optional)")).toHaveValue("Remote");
    await user.clear(within(role).getByLabelText("Role title"));
    await user.type(within(role).getByLabelText("Role title"), "Senior backend engineer");
    await user.click(within(role).getByRole("button", { name: "Save opportunity" }));
    await waitFor(() => expect(within(role).getByLabelText("Role title")).toBeDisabled());
    expect(await within(role).findByText(/Saved or already kept/)).toBeInTheDocument();
    await user.click(within(article).getByRole("button", { name: "Add role" }));
    const added = within(article).getByRole("form", { name: "Review role: Untitled role" });
    await user.click(within(added).getByRole("button", { name: "Remove role untitled from review" }));
    expect(within(article).getAllByRole("form")).toHaveLength(1);
  });

  it("pages without another paid search and preserves edits when switching source", async () => {
    const posts: DiscoveredOpportunity[] = Array.from({ length: 11 }, (_, index) => ({
      ...opportunity, externalId: `https://boards.greenhouse.io/river/jobs/${index}`,
      sourceUrl: `https://boards.greenhouse.io/river/jobs/${index}`, title: `Engineer ${index}`,
    }));
    posts.push({ ...opportunity, source: "linkedin", externalId: "linkedin-role", title: "LinkedIn engineer", sourceUrl: "https://www.linkedin.com/jobs/view/456" });
    vi.mocked(runMonidSearch).mockResolvedValue({ ok: true, data: searchResult({ posts }) });
    const user = userEvent.setup();
    render(<MonidJobsScreen configured />);
    await runSearch(user);
    const company = within(screen.getByRole("article", { name: "Engineer 0" })).getByLabelText("Company (optional)");
    await user.clear(company);
    await user.type(company, "Unsaved company edit");
    expect(screen.queryByRole("article", { name: "Engineer 10" })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByRole("combobox", { name: "Review source" }), "linkedin");
    expect(screen.getByRole("article", { name: "LinkedIn engineer" })).toBeInTheDocument();
    expect(screen.queryByRole("article", { name: "Engineer 0" })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByRole("combobox", { name: "Review source" }), "greenhouse");
    expect(within(screen.getByRole("article", { name: "Engineer 0" })).getByLabelText("Company (optional)")).toHaveValue("Unsaved company edit");
    await user.click(screen.getByRole("button", { name: "Show more results · no new search" }));
    expect(screen.getByRole("article", { name: "Engineer 10" })).toBeInTheDocument();
    expect(runMonidSearch).toHaveBeenCalledTimes(1);
  });

  it("keeps results and known charges visible alongside partial channel failures", async () => {
    vi.mocked(runMonidSearch).mockResolvedValue({ ok: true, data: searchResult({
      runs: [{ source: "greenhouse", runId: "run-greenhouse", costUsd: 0.00015, quotedCostUsd: 0.00015 }, { source: "linkedin", runId: "run-linkedin", costUsd: null, quotedCostUsd: 0.011, error: "LinkedIn run is still pending; check its run history." }],
      costIncomplete: true,
    }) });
    const user = userEvent.setup();
    render(<MonidJobsScreen configured />);
    await runSearch(user);
    expect(screen.getByText(/Known charges/)).toHaveTextContent("$0.00015 USD");
    expect(screen.getByText(/Some charges are unknown/)).toBeInTheDocument();
    expect(screen.getByText(/LinkedIn run is still pending/)).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Channel costs and outcomes" })).toHaveTextContent("Charge unknown");
    expect(screen.getByRole("article", { name: "Backend engineer" })).toBeInTheDocument();
  });

  it("does not describe all-channel failures as an empty successful search", async () => {
    vi.mocked(runMonidSearch).mockResolvedValue({ ok: true, data: searchResult({ posts: [], costUsd: 0, costIncomplete: true,
      runs: [{ source: "linkedin", costUsd: null, quotedCostUsd: 0.011, error: "Provider rejected the request." }],
    }) });
    const user = userEvent.setup();
    render(<MonidJobsScreen configured />);
    await runSearch(user);
    expect(screen.getByText(/No reviewable results were returned/)).toBeInTheDocument();
    expect(screen.queryByText(/No results matched this query/)).not.toBeInTheDocument();
    expect(screen.getByText("Provider rejected the request.")).toBeInTheDocument();
  });

  it("blocks approval when any current channel quote is unavailable", async () => {
    vi.mocked(getMonidQuote).mockResolvedValue({ ok: true, data: {
      runs: [{ source: "linkedin", quotedCostUsd: null, error: "Current price unavailable." }], quotedCostUsd: 0, ready: false, runsPerDay: 5, dailyCostUsd: 0,
    } });
    const user = userEvent.setup();
    render(<MonidJobsScreen configured />);
    await user.type(screen.getByRole("textbox", { name: "Keywords" }), "engineer");
    await user.click(screen.getByRole("button", { name: "Get current price · free" }));
    expect(await screen.findByRole("button", { name: "Approve $0 USD and search" })).toBeDisabled();
    expect(screen.getByText("Price unavailable")).toBeInTheDocument();
    expect(screen.getByText(/batch cannot start/)).toBeInTheDocument();
    expect(runMonidSearch).not.toHaveBeenCalled();
  });

  it("keeps the setup explanation visible when the server is not configured", () => {
    render(<MonidJobsScreen configured={false} />);
    expect(screen.getByRole("button", { name: "Get current price · free" })).toBeDisabled();
    expect(screen.getByRole("link", { name: "Open job search settings" })).toHaveAttribute("href", "/settings?section=jobs");
  });
});
