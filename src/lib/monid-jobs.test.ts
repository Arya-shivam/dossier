import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => ({ callTool: vi.fn(), connect: vi.fn(), close: vi.fn() }));
vi.mock("@modelcontextprotocol/client", () => ({ Client: class { callTool = rpc.callTool; connect = rpc.connect; close = rpc.close; }, StreamableHTTPClientTransport: class {} }));
vi.mock("@/lib/job-search/config", () => ({
  loadJobSearchConfig: vi.fn(async () => ({ monid: { key: "private-test-key", keyState: "set" } })),
}));
vi.mock("@/lib/action", () => ({ ActionError: class ActionError extends Error {} }));
import { buildXSearchQuery, isWithinLast24Hours, quoteMonidJobs, searchMonidJobs } from "./monid-jobs";
import { DISCOVERY_SOURCES } from "./discovery";

const money = (value: number) => ({ value, currency: "USD" });
const runId = "01M6C0CEG8APPCBN7BFDSZ6MKS";
const state = { multiplier: 1, linkedinFailed: false, xInspectFailed: false, wrongDomain: false, billingOnly: false, interrupted: false, includeStaleXPost: false };
const wrapped = (structuredContent: unknown) => ({ structuredContent, content: [] });
const inspection = (provider: string, endpoint: string) => {
  if (endpoint === "/twitter/search-posts") {
    return {
      provider,
      endpoint,
      input: { queryParams: { properties: { query: {} }, required: ["query"] } },
      price: { type: "PER_CALL", amount: money(0.00188 * state.multiplier) },
    };
  }
  let price: unknown;
  let keys: string[];
  if (endpoint === "/indeed.jobs") {
    price = { type: "PER_UNIT_MATRIX", selectors: [{ key: "route", in: "body" }], variants: [{ when: { route: "octopus" }, price: { type: "PER_RESULT", amount: money(0.00009 * state.multiplier), flatFee: money(0.00088 * state.multiplier) } }] };
    keys = ["query", "location", "country", "route", "limit", "postedLimit"];
  } else if (provider === "apify") {
    price = { type: "PER_RESULT", amount: money(0.001 * state.multiplier), flatFee: money(0.001 * state.multiplier) };
    keys = ["jobTitles", "locations", "maxItems", "sortBy", "postedLimit"];
  } else {
    price = { type: "PER_UNIT", amount: money(0.002 * state.multiplier), per: 1, unit: "credit" };
    keys = ["query", "numResults", "country", "freshness", "queryFanout", "markdownOptions", "includeDomains", "excludeDomains"];
  }
  return { provider, endpoint, input: { bodyType: "json", body: { properties: Object.fromEntries(keys.map((key) => [key, {}])) } }, price };
};

beforeEach(() => {
  Object.assign(state, { multiplier: 1, linkedinFailed: false, xInspectFailed: false, wrongDomain: false, billingOnly: false, interrupted: false, includeStaleXPost: false });
  vi.clearAllMocks();
  rpc.connect.mockResolvedValue(undefined);
  rpc.close.mockResolvedValue(undefined);
  rpc.callTool.mockImplementation(async ({ name, arguments: args }) => {
    if (name === "monid_inspect") {
      if (state.xInspectFailed && args.endpoint === "/twitter/search-posts") {
        return wrapped({ provider: args.provider, endpoint: args.endpoint, input: { queryParams: { properties: { q: {} }, required: ["q"] } }, price: { type: "PER_CALL", amount: money(0.00188) } });
      }
      return wrapped(inspection(args.provider, args.endpoint));
    }
    if (state.interrupted) throw new Error("Authorization: Bearer private-test-key");
    if (args.endpoint === "/twitter/search-posts") {
      const recentDate = new Date(Date.now() - 2 * 60 * 60 * 1000).toUTCString();
      const staleDate = new Date(Date.now() - 48 * 60 * 60 * 1000).toUTCString();
      const posts = Array.from({ length: 14 }, (_, i) => ({
        rest_id: String(100000 + i),
        url: `https://x.com/team/status/${100000 + i}`,
        core: { user_results: { result: { core: { screen_name: "team", name: "Team" } } } },
        legacy: {
          id_str: String(100000 + i),
          full_text: `We're hiring a Backend Engineer #${i + 1}`,
          created_at: state.includeStaleXPost && i === 0 ? staleDate : recentDate,
        },
      }));
      return wrapped({ runId, provider: args.provider, endpoint: args.endpoint, status: "COMPLETED", providerResponse: { httpStatus: 200 }, output: { success: true, posts }, cost: money(0.00188), billedUnits: 1 });
    }
    const linkedin = args.provider === "apify";
    const indeed = args.endpoint === "/indeed.jobs";
    const output = linkedin
      ? []
      : indeed
        ? { found: true, data: { jobs: [] } }
        : { results: [{ title: "Backend Engineer", url: state.wrongDomain ? "https://example.com/news" : "https://job-boards.greenhouse.io/river/jobs/123", description: "Backend Engineer — indexed excerpt only." }] };
    const cost = linkedin ? 0.004 : indeed ? 0.00088 : 0.002;
    return wrapped({ runId, provider: args.provider, endpoint: args.endpoint, status: "COMPLETED", providerResponse: { httpStatus: linkedin && state.linkedinFailed ? 503 : 200 }, output,
      ...(state.billingOnly ? { billing: { reportedCost: { value: cost * 1_000_000, currency: "USD", unit: "MICRO_DOLLAR" } } } : { cost: money(cost) }),
    });
  });
});

const paidCalls = () => rpc.callTool.mock.calls.filter(([request]) => request.name === "monid_run");

describe("multi-source spending and evidence boundaries", () => {
  it("calculates each bounded route and per-credit quote without starting a paid run", async () => {
    const quote = await quoteMonidJobs({ query: "engineer", sources: [...DISCOVERY_SOURCES] });
    expect(quote.ready).toBe(true);
    expect(quote.quotedCostUsd).toBeCloseTo(0.02466, 8);
    expect(quote.runs.find((run) => run.source === "x")?.quotedCostUsd).toBe(0.00188);
    expect(quote.runs.find((run) => run.source === "linkedin")?.quotedCostUsd).toBe(0.011);
    expect(paidCalls()).toHaveLength(0);
  });

  it("runs X on ScrapeCreators with last-24h queryParams and caps results to 10", async () => {
    const quote = await quoteMonidJobs({ query: "engineer", sources: ["x"] });
    expect(quote.ready).toBe(true);
    expect(quote.quotedCostUsd).toBe(0.00188);

    const search = await searchMonidJobs({ query: "engineer", sources: ["x"], approvedQuoteUsd: quote.quotedCostUsd });
    expect(search.posts).toHaveLength(10);
    expect(search.posts.every((post) => post.source === "x")).toBe(true);
    expect(search.runs[0]).toMatchObject({ source: "x", costUsd: 0.00188, quotedCostUsd: 0.00188 });
    expect(search.runs[0].error).toBeUndefined();
    const xCall = paidCalls()[0]?.[0]?.arguments;
    expect(xCall?.provider).toBe("scrapecreators");
    expect(xCall?.endpoint).toBe("/twitter/search-posts");
    expect(xCall?.input?.queryParams?.query).toMatch(/^engineer hiring after:\d{4}-\d{2}-\d{2}$/);
    expect(xCall?.input?.queryParams?.query).not.toContain("-filter:replies");
  });

  it("enforces 24-hour upstream filters on every channel and drops dated postings older than 24h", async () => {
    state.includeStaleXPost = true;
    const quote = await quoteMonidJobs({ query: "backend engineer", location: "Bengaluru", sources: ["x", "linkedin", "indeed", "greenhouse"] });
    expect(quote.ready).toBe(true);

    const search = await searchMonidJobs({ query: "backend engineer", location: "Bengaluru", sources: ["x", "linkedin", "indeed", "greenhouse"], approvedQuoteUsd: quote.quotedCostUsd });
    // 10 normalized X posts minus 1 stale (48h old) post + 1 undated 24h-freshness Greenhouse result.
    expect(search.posts.filter((post) => post.source === "x")).toHaveLength(9);
    expect(search.posts.filter((post) => post.source === "greenhouse")).toHaveLength(1);

    const callsByEndpoint = new Map(paidCalls().map(([request]) => [request.arguments.endpoint, request.arguments.input]));
    expect(callsByEndpoint.get("/twitter/search-posts")?.queryParams?.query).toContain("after:");
    expect(callsByEndpoint.get("/harvestapi/linkedin-job-search")?.body).toMatchObject({ postedLimit: "24h" });
    expect(callsByEndpoint.get("/indeed.jobs")?.body).toMatchObject({ postedLimit: "24h" });
    expect(callsByEndpoint.get("/web/search")?.body).toMatchObject({ freshness: "last_24_hours" });
  });

  it("compacts long profile-skill queries for X and validates the 24-hour recency helper", () => {
    expect(buildXSearchQuery("Backend Engineer TypeScript Node.js PostgreSQL AWS Docker", "Remote", "2026-12-03"))
      .toBe("Backend Engineer TypeScript Node.js hiring Remote after:2026-12-03");
    const nowMs = Date.parse("2026-12-04T12:00:00Z");
    expect(isWithinLast24Hours("2026-12-04T10:00:00Z", nowMs)).toBe(true);
    expect(isWithinLast24Hours("2026-12-03T11:59:59Z", nowMs)).toBe(false);
    expect(isWithinLast24Hours(undefined, nowMs)).toBe(true);
  });

  it("skips an unavailable X channel without blocking healthy channels in quotes or searches", async () => {
    state.xInspectFailed = true;
    const quote = await quoteMonidJobs({ query: "engineer", sources: ["x", "linkedin", "greenhouse"] });
    expect(quote.ready).toBe(true);
    expect(quote.runs.find((run) => run.source === "x")).toMatchObject({ quotedCostUsd: null, error: expect.stringContaining("Endpoint inputs changed") });
    expect(quote.quotedCostUsd).toBeCloseTo(0.013, 8);

    const search = await searchMonidJobs({ query: "engineer", sources: ["x", "linkedin", "greenhouse"], approvedQuoteUsd: quote.quotedCostUsd });
    expect(search.posts.map((post) => post.source)).toEqual(["greenhouse"]);
    expect(search.runs.find((run) => run.source === "x")).toMatchObject({ costUsd: 0, quotedCostUsd: 0, error: expect.stringContaining("Endpoint inputs changed") });
    expect(paidCalls()).toHaveLength(2);
    expect(paidCalls().map(([request]) => request.arguments.endpoint)).not.toContain("/twitter/search-posts");

    // When only the failing channel is selected, the batch stays blocked.
    const xOnly = await quoteMonidJobs({ query: "engineer", sources: ["x"] });
    expect(xOnly.ready).toBe(false);
    await expect(searchMonidJobs({ query: "engineer", sources: ["x"], approvedQuoteUsd: 0.01 })).rejects.toThrow();
  });

  it("rechecks all prices and refuses increased scope prices before spending on any channel", async () => {
    const input = { query: "engineer", sources: [...DISCOVERY_SOURCES] };
    const approved = await quoteMonidJobs(input);
    state.multiplier = 2;
    await expect(searchMonidJobs({ ...input, approvedQuoteUsd: approved.quotedCostUsd })).rejects.toThrow();
    expect(paidCalls()).toHaveLength(0);
  });

  it("retains charged failures separately from successful partial results without paid retries", async () => {
    state.linkedinFailed = true;
    const result = await searchMonidJobs({ query: "engineer", sources: ["linkedin", "greenhouse"], approvedQuoteUsd: 0.013 });
    expect(result.posts.map((post) => post.source)).toEqual(["greenhouse"]);
    expect(result.runs.find((run) => run.source === "linkedin")).toMatchObject({ costUsd: 0.004, error: expect.any(String) });
    expect(result.costUsd).toBe(0.006);
    expect(result.costIncomplete).toBe(false);
    expect(paidCalls()).toHaveLength(2);
  });

  it("does not label unrelated sites as requested ATS evidence", async () => {
    state.wrongDomain = true;
    const result = await searchMonidJobs({ query: "engineer", sources: ["greenhouse"], approvedQuoteUsd: 0.002 });
    expect(result.posts).toEqual([]);
    expect(result.runs[0]).toMatchObject({ costUsd: 0.002, error: expect.any(String) });
    expect(paidCalls()).toHaveLength(1);
  });

  it("reads the provider's micro-dollar receipt without multiplying it as whole dollars", async () => {
    state.billingOnly = true;
    const result = await searchMonidJobs({ query: "engineer", sources: ["greenhouse"], approvedQuoteUsd: 0.002 });
    expect(result.costUsd).toBe(0.002);
    expect(result.costIncomplete).toBe(false);
    expect(result.posts[0].evidenceKind).toBe("search-result");
  });

  it("reports unknown charges rather than zero billing and never leaks request credentials", async () => {
    state.interrupted = true;
    const result = await searchMonidJobs({ query: "engineer", sources: ["greenhouse"], approvedQuoteUsd: 0.002 });
    expect(result.costIncomplete).toBe(true);
    expect(result.runs[0].costUsd).toBeNull();
    expect(JSON.stringify(result)).not.toContain("private-test-key");
    expect(paidCalls()).toHaveLength(1);
  });
});
