import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DiscoveredOpportunity } from "@/lib/discovery";
import type { MonidJobsSearch } from "@/lib/monid-job-search";

import { getMonidQuote, runMonidSearch, saveMonidApiKey, saveMonidOpportunity } from "./monid-actions";
import { MonidJobsScreen } from "./monid-jobs-screen";

vi.mock("next/link", () => ({ default: ({ href, ...props }: ComponentProps<"a">) => <a href={href} {...props} /> }));
vi.mock("@/components/toast", () => ({ toastResult: (result: unknown) => result }));
vi.mock("./monid-actions", () => ({ getMonidQuote: vi.fn(), runMonidSearch: vi.fn(), saveMonidApiKey: vi.fn(), saveMonidOpportunity: vi.fn() }));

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
    quotedCostUsd: 0.01463, ready: true, runsPerDay: 5, dailyCostUsd: 0.07315, resolvedQuery: "backend engineer",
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

  it("renders compressed cards by default, expands details via dropdown, and saves reviewed provider facts", async () => {
    const user = userEvent.setup();
    render(<MonidJobsScreen configured />);
    await runSearch(user);
    const article = screen.getByRole("article", { name: "Backend engineer" });
    expect(within(article).getByText("Greenhouse", { exact: true })).toBeInTheDocument();
    expect(within(article).getByRole("link", { name: /View source on Greenhouse/ })).toHaveAttribute("href", opportunity.sourceUrl);
    // Compressed by default: full evidence section and role form stay collapsed inside the View details dropdown.
    expect(within(article).queryByRole("form", { name: "Review role: Backend engineer" })).not.toBeInTheDocument();
    const toggle = within(article).getByRole("button", { name: "View details" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    await user.click(toggle);
    expect(within(article).getByRole("button", { name: "Hide details" })).toHaveAttribute("aria-expanded", "true");
    expect(within(article).getByText("Indexed snippet · partial evidence")).toBeInTheDocument();
    expect(within(article).getAllByRole("link", { name: /Application link/ })[0]).toHaveAttribute("href", "https://boards.greenhouse.io/river/jobs/123#app");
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

  it("pages without another paid search and preserves edits across collapse/expand and source switching", async () => {
    const posts: DiscoveredOpportunity[] = Array.from({ length: 11 }, (_, index) => ({
      ...opportunity, externalId: `https://boards.greenhouse.io/river/jobs/${index}`,
      sourceUrl: `https://boards.greenhouse.io/river/jobs/${index}`, title: `Engineer ${index}`,
    }));
    posts.push({ ...opportunity, source: "linkedin", externalId: "linkedin-role", title: "LinkedIn engineer", sourceUrl: "https://www.linkedin.com/jobs/view/456" });
    vi.mocked(runMonidSearch).mockResolvedValue({ ok: true, data: searchResult({ posts }) });
    const user = userEvent.setup();
    render(<MonidJobsScreen configured />);
    await runSearch(user);

    const card0 = screen.getByRole("article", { name: "Engineer 0" });
    await user.click(within(card0).getByRole("button", { name: "View details" }));
    const company = within(card0).getByLabelText("Company (optional)");
    await user.clear(company);
    await user.type(company, "Unsaved company edit");

    // Collapse and re-expand preserves unsaved edits.
    await user.click(within(card0).getByRole("button", { name: "Hide details" }));
    expect(within(card0).queryByLabelText("Company (optional)")).not.toBeInTheDocument();
    await user.click(within(card0).getByRole("button", { name: "View details" }));
    expect(within(card0).getByLabelText("Company (optional)")).toHaveValue("Unsaved company edit");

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

  it("shows only postings from the last 24 hours (plus undated 24h-freshness indexed snippets)", async () => {
    const freshIso = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    const staleIso = new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString();
    vi.mocked(runMonidSearch).mockResolvedValue({
      ok: true,
      data: searchResult({
        posts: [
          { ...opportunity, source: "x", externalId: "x-fresh", sourceUrl: "https://x.com/i/web/status/1", title: "Fresh X Engineer", postedAt: freshIso },
          { ...opportunity, source: "x", externalId: "x-stale", sourceUrl: "https://x.com/i/web/status/2", title: "Stale X Engineer", postedAt: staleIso },
          { ...opportunity, title: "Indexed Greenhouse Engineer", postedAt: undefined },
        ],
      }),
    });
    const user = userEvent.setup();
    render(<MonidJobsScreen configured />);
    await runSearch(user);

    expect(screen.getByText("Last 24 hours only")).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Fresh X Engineer" })).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Indexed Greenhouse Engineer" })).toBeInTheDocument();
    expect(screen.queryByRole("article", { name: "Stale X Engineer" })).not.toBeInTheDocument();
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

  it("blocks approval when all current channel quotes are unavailable", async () => {
    vi.mocked(getMonidQuote).mockResolvedValue({ ok: true, data: {
      runs: [{ source: "linkedin", quotedCostUsd: null, error: "Current price unavailable." }], quotedCostUsd: 0, ready: false, runsPerDay: 5, dailyCostUsd: 0, resolvedQuery: "engineer",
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

  it("skips unavailable X and lets the user approve and search the remaining available channels", async () => {
    vi.mocked(getMonidQuote).mockResolvedValue({
      ok: true,
      data: {
        runs: [
          { source: "x", quotedCostUsd: null, error: "Endpoint inputs changed on Monid. Skipped; no paid search started." },
          { source: "linkedin", quotedCostUsd: 0.011 },
          { source: "greenhouse", quotedCostUsd: 0.002 },
        ],
        quotedCostUsd: 0.013,
        ready: true,
        runsPerDay: 5,
        dailyCostUsd: 0.065,
        resolvedQuery: "engineer",
      },
    });
    const user = userEvent.setup();
    render(<MonidJobsScreen configured />);
    await user.type(screen.getByRole("textbox", { name: "Keywords" }), "engineer");
    await user.click(screen.getByRole("button", { name: "Get current price · free" }));

    const approve = await screen.findByRole("button", { name: "Approve $0.013 USD and search 2 available channels" });
    expect(approve).toBeEnabled();
    expect(screen.getByText(/skipping X/)).toBeInTheDocument();

    await user.click(approve);
    await screen.findByRole("heading", { name: "Opportunities to review" });
    expect(runMonidSearch).toHaveBeenCalledWith(
      expect.objectContaining({
        query: "engineer",
        sources: ["linkedin", "greenhouse"],
        approvedQuoteUsd: 0.013,
      }),
    );
  });

  it("uses profile/resume skills automatically when Keywords is left blank", async () => {
    vi.mocked(getMonidQuote).mockResolvedValue({
      ok: true,
      data: {
        runs: [{ source: "greenhouse", quotedCostUsd: 0.002 }],
        quotedCostUsd: 0.002,
        ready: true,
        runsPerDay: 5,
        dailyCostUsd: 0.01,
        resolvedQuery: "Backend Engineer TypeScript Node.js PostgreSQL",
      },
    });
    const user = userEvent.setup();
    render(
      <MonidJobsScreen
        configured
        defaultKeywords="Backend Engineer TypeScript Node.js PostgreSQL"
        defaultKeywordsSource="profile-skills"
      />,
    );

    await user.click(screen.getByRole("button", { name: "Get current price · free" }));
    expect(getMonidQuote).toHaveBeenCalledWith(
      expect.objectContaining({ query: "Backend Engineer TypeScript Node.js PostgreSQL" }),
    );
    const approve = await screen.findByRole("button", { name: "Approve $0.002 USD and search" });
    expect(screen.getByText(/Keywords from profile skills/)).toBeInTheDocument();
    await user.click(approve);
    await screen.findByRole("heading", { name: "Opportunities to review" });
    expect(runMonidSearch).toHaveBeenCalledWith(
      expect.objectContaining({ query: "Backend Engineer TypeScript Node.js PostgreSQL" }),
    );
  });

  it("keeps the setup explanation visible when no key is configured and lets the user save a key inline", async () => {
    vi.mocked(saveMonidApiKey).mockResolvedValue({ ok: true, data: { keyState: "set" } });
    const user = userEvent.setup();
    render(<MonidJobsScreen configured={false} keyState="none" />);
    expect(screen.getByRole("button", { name: "Get current price · free" })).toBeDisabled();
    expect(screen.getByRole("link", { name: "Open job search settings" })).toHaveAttribute("href", "/settings?section=jobs");

    await user.type(screen.getByLabelText("Monid API key"), "monid_inline_key");
    await user.click(screen.getByRole("button", { name: "Save API key" }));

    expect(saveMonidApiKey).toHaveBeenCalledWith({ value: "monid_inline_key" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Get current price · free" })).toBeEnabled());
    expect(screen.queryByRole("form", { name: "Add Monid API key" })).not.toBeInTheDocument();
  });
});
