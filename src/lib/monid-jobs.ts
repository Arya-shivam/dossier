import "server-only";

import { setTimeout as delay } from "node:timers/promises";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";

import { ActionError } from "@/lib/action";
import type { DiscoverySource } from "@/lib/discovery";
import { loadJobSearchConfig } from "@/lib/job-search/config";
import { MONID_MAX_BATCH_QUOTE_USD, MONID_RESULTS_PER_SOURCE, monidJobsInputSchema, type MonidJobSearchInput, type MonidJobsQuote, type MonidJobsSearch } from "@/lib/monid-job-search";
import { normalizeMonidJobResults } from "@/lib/monid-job-results";

type Plan = {
  source: DiscoverySource;
  provider: string;
  endpoint: string;
  body?: Record<string, unknown>;
  queryParams?: Record<string, unknown>;
  domains?: readonly string[];
};
const ATS_DOMAINS = {
  greenhouse: ["boards.greenhouse.io", "job-boards.greenhouse.io"],
  lever: ["jobs.lever.co"],
  ashby: ["jobs.ashbyhq.com"],
} as const;
const PORTAL_DOMAINS = ["glassdoor.com", "glassdoor.co.uk", "monster.com", "ziprecruiter.com", "naukri.com", "wellfound.com", "dice.com", "workatastartup.com"];
const EXCLUDED_CAREER_DOMAINS = ["linkedin.com", "indeed.com", ...PORTAL_DOMAINS, ...Object.values(ATS_DOMAINS).flat()];

/** Every Monid job discovery search targets postings from the last 24 hours. */
export const MONID_RECENCY_WINDOW_HOURS = 24;
const MONID_RECENCY_WINDOW_MS = MONID_RECENCY_WINDOW_HOURS * 60 * 60 * 1000;

const moneySchema = z.object({ value: z.number().finite().nonnegative(), currency: z.literal("USD") });
const schemaFieldsSchema = z.object({ properties: z.record(z.string(), z.unknown()), required: z.array(z.string()).optional() });
const inspectionSchema = z.object({
  provider: z.string(),
  endpoint: z.string(),
  input: z.object({
    bodyType: z.literal("json").optional(),
    body: schemaFieldsSchema.optional(),
    queryParams: schemaFieldsSchema.optional(),
  }),
  price: z.record(z.string(), z.unknown()),
});
const simplePriceSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("PER_CALL"), amount: moneySchema }),
  z.object({ type: z.literal("PER_RESULT"), amount: moneySchema, flatFee: moneySchema.optional() }),
]);
const toolResultSchema = z.object({ isError: z.boolean().optional(), structuredContent: z.unknown().optional(), content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional() });
const runSchema = z.object({
  runId: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/),
  status: z.enum(["READY", "QUEUED", "RUNNING", "STOPPING", "COMPLETED", "FAILED", "BLOCKED", "STOPPED", "TIMED_OUT"]),
  provider: z.string().optional(), endpoint: z.string().optional(),
  providerResponse: z.object({ httpStatus: z.number().int(), error: z.unknown().optional() }).nullable().optional(),
  output: z.unknown().optional(), cost: moneySchema.nullable().optional(),
  billing: z.object({ reportedCost: z.object({ value: z.number().finite().nonnegative(), currency: z.literal("USD"), unit: z.literal("MICRO_DOLLAR") }).nullable().optional() }).nullable().optional(),
  billedUnits: z.number().nonnegative().nullable().optional(), resultCount: z.number().nonnegative().nullable().optional(),
});

/**
 * Builds a concise Google-indexed X search query for ScrapeCreators `/twitter/search-posts`:
 * avoids X-only operators (`-filter:replies`) and overly long AND chains so fresh hiring tweets match cleanly.
 */
export function buildXSearchQuery(query: string, location: string | undefined, afterDate: string): string {
  const tokens = query
    .replace(/[,;|]+/g, " ")
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0 && !/^[0-9]+$/.test(token));
  const compactQuery = (tokens.length > 4 ? tokens.slice(0, 4) : tokens).join(" ") || query.trim();
  return [compactQuery, "hiring", location?.trim() || "", `after:${afterDate}`].filter(Boolean).join(" ");
}

/**
 * Keeps undated results from upstream 24h-freshness web indices while strictly dropping
 * any dated posting whose timestamp is older than 24 hours.
 */
export function isWithinLast24Hours(postedAt: string | undefined, nowMs: number = Date.now()): boolean {
  if (!postedAt) return true;
  const ts = Date.parse(postedAt);
  if (Number.isNaN(ts)) return true;
  return nowMs - ts <= MONID_RECENCY_WINDOW_MS;
}

function plansFor(input: MonidJobSearchInput, now: Date = new Date()): Plan[] {
  const country = input.country === "uk" ? "gb" : input.country ?? "us";
  const countryName = new Intl.DisplayNames(["en"], { type: "region" }).of(country.toUpperCase()) ?? country;
  const location = input.location || countryName;
  const query = [input.query, input.location].filter(Boolean).join(" ");
  const afterDate = new Date(now.getTime() - MONID_RECENCY_WINDOW_MS).toISOString().slice(0, 10);
  return input.sources.map((source): Plan => {
    // ScrapeCreators /twitter/search-posts is Monid's top-ranked stable X endpoint ($0.00188/call flat PER_CALL, no rotating route matrix).
    if (source === "x") {
      return {
        source,
        provider: "scrapecreators",
        endpoint: "/twitter/search-posts",
        queryParams: { query: buildXSearchQuery(input.query, input.location, afterDate) },
      };
    }
    if (source === "linkedin") {
      return {
        source,
        provider: "apify",
        endpoint: "/harvestapi/linkedin-job-search",
        body: { jobTitles: [input.query], locations: [location], maxItems: MONID_RESULTS_PER_SOURCE, sortBy: "date", postedLimit: "24h" },
      };
    }
    if (source === "indeed") {
      return {
        source,
        provider: "anyapi",
        endpoint: "/indeed.jobs",
        body: { query: input.query, location, country: country === "gb" ? "uk" : country, route: "octopus", limit: MONID_RESULTS_PER_SOURCE, postedLimit: "24h" },
      };
    }
    const domains = source === "job-portal" ? PORTAL_DOMAINS : source === "careers" ? undefined : ATS_DOMAINS[source];
    return { source, provider: "context.dev", endpoint: "/web/search", domains, body: {
      query: source === "careers" ? `${query} (inurl:careers OR inurl:jobs) (job OR apply)` : query,
      numResults: MONID_RESULTS_PER_SOURCE, country, freshness: "last_24_hours", queryFanout: false,
      markdownOptions: { enabled: false },
      ...(domains ? { includeDomains: domains } : { excludeDomains: EXCLUDED_CAREER_DOMAINS }),
    } };
  });
}

function quotedPrice(value: unknown, plan: Plan): number {
  const inspection = inspectionSchema.parse(value);
  if (inspection.provider !== plan.provider || inspection.endpoint !== plan.endpoint) throw new Error("Endpoint identity changed.");
  const sentFields = plan.queryParams ?? plan.body ?? {};
  const specFields = plan.queryParams ? inspection.input.queryParams : inspection.input.body;
  if (!specFields || (!plan.queryParams && inspection.input.bodyType !== "json")) throw new Error("Endpoint inputs changed.");
  const properties = specFields.properties;
  if (Object.keys(sentFields).some((key) => !(key in properties)) || (specFields.required ?? []).some((key) => !(key in sentFields))) throw new Error("Endpoint inputs changed.");
  const price = inspection.price;
  let selected: unknown = price;
  if (price.type === "PER_UNIT_MATRIX") {
    const matrix = z.object({ selectors: z.array(z.object({ key: z.literal("route"), in: z.literal("body") })).length(1), variants: z.array(z.object({ when: z.record(z.string(), z.unknown()), price: z.unknown() })) }).parse(price);
    const routeValue = plan.body?.route ?? false;
    const matching = matrix.variants.filter((variant) => Object.keys(variant.when).length === 1 && variant.when.route === routeValue);
    if (matching.length !== 1) throw new Error("Route quote is ambiguous.");
    selected = matching[0].price;
  }
  if (plan.provider === "context.dev") {
    const creditPrice = z.object({ type: z.literal("PER_UNIT"), amount: moneySchema, per: z.literal(1), unit: z.literal("credit") }).parse(price);
    // Exactly ten results, no query fan-out, no Markdown: at most one search credit.
    return creditPrice.amount.value;
  }
  const parsed = simplePriceSchema.parse(selected);
  return parsed.type === "PER_CALL" ? parsed.amount.value : parsed.amount.value * MONID_RESULTS_PER_SOURCE + (parsed.flatFee?.value ?? 0);
}

async function withMonid<T>(work: (client: Client, signal: AbortSignal) => Promise<T>): Promise<T> {
  const { monid } = await loadJobSearchConfig();
  const key = monid.key?.trim();
  if (!key) {
    throw new ActionError(
      monid.keyState === "unreadable"
        ? "Your saved Monid API key can't be read. Enter it again in Settings → Job search."
        : "Add your Monid API key in Settings → Job search before searching.",
    );
  }
  const client = new Client({ name: "dossier-job-search", version: "1.0.0" });
  const signal = AbortSignal.timeout(180_000);
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("https://mcp.monid.ai/v1"), { requestInit: { headers: { Authorization: `Bearer ${key}` }, signal } }), { timeout: 30_000 });
    return await work(client, signal);
  } catch (error) {
    if (error instanceof ActionError) throw error;
    throw new ActionError("Monid could not be reached. Check your Monid API key and workspace access. No paid request is retried automatically.");
  } finally {
    await client.close().catch(() => undefined);
  }
}

async function call(client: Client, signal: AbortSignal, name: string, args: Record<string, unknown>): Promise<unknown> {
  const result = toolResultSchema.parse(await client.callTool({ name, arguments: args }, { timeout: 30_000, signal }));
  if (result.isError) throw new Error("Monid rejected this operation.");
  if (result.structuredContent != null) return result.structuredContent;
  const texts = result.content?.filter((part) => part.type === "text");
  if (texts?.length === 1 && texts[0].text) return JSON.parse(texts[0].text);
  throw new Error("Monid returned an unreadable response.");
}

function inspectionFailureMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (message === "Endpoint inputs changed.") return "Endpoint inputs changed on Monid. Skipped; no paid search started.";
  if (message === "Route quote is ambiguous.") return "Configured route is unavailable on Monid. Skipped; no paid search started.";
  if (message === "Endpoint identity changed.") return "Endpoint identity changed on Monid. Skipped; no paid search started.";
  if (message === "Monid rejected this operation.") return "Monid rejected inspection for this channel. Skipped; no paid search started.";
  return "The current endpoint schema or price could not be verified. Skipped; no paid search started.";
}

async function inspectPlans(client: Client, signal: AbortSignal, plans: Plan[]): Promise<MonidJobsQuote> {
  const inspections = new Map<string, Promise<unknown>>();
  const runs = await Promise.all(plans.map(async (plan) => {
    try {
      const key = `${plan.provider}:${plan.endpoint}`;
      let inspection = inspections.get(key);
      if (!inspection) { inspection = call(client, signal, "monid_inspect", { provider: plan.provider, endpoint: plan.endpoint }); inspections.set(key, inspection); }
      const quotedCostUsd = quotedPrice(await inspection, plan);
      return { source: plan.source, quotedCostUsd };
    } catch (error) {
      return { source: plan.source, quotedCostUsd: null, error: inspectionFailureMessage(error) };
    }
  }));
  const availableRuns = runs.filter((run) => run.quotedCostUsd !== null);
  const quotedCostUsd = Number(availableRuns.reduce((sum, run) => sum + (run.quotedCostUsd ?? 0), 0).toFixed(8));
  // One unavailable channel (e.g. schema/route drift) skips itself instead of blocking healthy channels.
  return { runs, quotedCostUsd, ready: availableRuns.length > 0 && quotedCostUsd <= MONID_MAX_BATCH_QUOTE_USD };
}

export async function quoteMonidJobs(raw: MonidJobSearchInput): Promise<MonidJobsQuote> {
  const input = monidJobsInputSchema.parse(raw);
  return withMonid((client, signal) => inspectPlans(client, signal, plansFor(input)));
}

export async function testMonidJobsConnection(): Promise<void> {
  const quote = await quoteMonidJobs({ query: "software engineer", sources: ["x", "linkedin", "indeed", "careers", "greenhouse", "lever", "ashby", "job-portal"] });
  if (!quote.ready) throw new ActionError("No Monid search endpoints could be verified within the $0.05 batch limit. Open Find Jobs to inspect per-channel quotes.");
}

async function runPlan(client: Client, signal: AbortSignal, plan: Plan, quotedCostUsd: number): Promise<{ posts: MonidJobsSearch["posts"]; run: MonidJobsSearch["runs"][number] }> {
  let runId: string | undefined;
  let costUsd: number | null = null;
  try {
    const runInput = plan.queryParams ? { queryParams: plan.queryParams } : { body: plan.body ?? {} };
    let payload = await call(client, signal, "monid_run", { provider: plan.provider, endpoint: plan.endpoint, input: runInput });
    let finalFetches = 0;
    for (let poll = 0; poll <= 45; poll++) {
      const run = runSchema.parse(payload);
      if ((runId && run.runId !== runId) || (run.provider && run.provider !== plan.provider) || (run.endpoint && run.endpoint !== plan.endpoint)) throw new Error("Monid returned a different run identity.");
      runId = run.runId;
      if (["COMPLETED", "FAILED", "BLOCKED", "STOPPED", "TIMED_OUT"].includes(run.status)) costUsd = run.cost?.value ?? (run.billing?.reportedCost ? run.billing.reportedCost.value / 1_000_000 : costUsd);
      if (run.providerResponse && (run.providerResponse.httpStatus < 200 || run.providerResponse.httpStatus >= 300 || run.providerResponse.error != null)) throw new ActionError(`Provider refused this search (HTTP ${run.providerResponse.httpStatus}).`);
      if (["FAILED", "BLOCKED", "STOPPED", "TIMED_OUT"].includes(run.status)) throw new ActionError(`Search ${run.status.toLowerCase().replaceAll("_", " ")}. Check the workspace balance and access controls.`);
      if (run.status === "COMPLETED") {
        if (!run.providerResponse || run.output === undefined || costUsd === null) {
          if (finalFetches < 3) {
            finalFetches++;
            if (finalFetches > 1) await delay(800, undefined, { signal });
            payload = await call(client, signal, "monid_get_run", { runId });
            continue;
          }
          throw new ActionError("Completed run omitted its provider status, evidence or actual charge.");
        }
        if (costUsd > quotedCostUsd + 0.00000001) throw new ActionError(`Actual charge $${costUsd} exceeded this channel's quote. Results were not accepted.`);
        if (plan.source === "x" && (run.billedUnits ?? 0) > 1) throw new ActionError("Provider exceeded the single-page request bound.");
        if ((plan.source === "linkedin" || plan.source === "indeed") && (run.billedUnits ?? 0) > MONID_RESULTS_PER_SOURCE) throw new ActionError("Provider exceeded the requested result bound.");
        let posts: MonidJobsSearch["posts"];
        try { posts = normalizeMonidJobResults(plan.source, run.output, plan.domains); }
        catch { throw new ActionError("The provider returned invalid or off-source evidence; results were rejected."); }
        return { posts, run: { source: plan.source, runId, costUsd, quotedCostUsd } };
      }
      if (poll === 45) break;
      await delay(2000, undefined, { signal });
      payload = await call(client, signal, "monid_get_run", { runId });
    }
    throw new ActionError("Search is still pending. Check its run before requesting another paid search.");
  } catch (error) {
    // Only our fixed parsing/lifecycle messages cross the boundary, never raw SDK errors.
    const message = error instanceof ActionError ? error.message : error instanceof z.ZodError ? "The provider response no longer matches the verified schema." : "Search failed or its connection was interrupted. Its charge may be unknown.";
    return { posts: [], run: { source: plan.source, ...(runId ? { runId } : {}), costUsd, quotedCostUsd, error: `${message} No automatic paid retry was made.` } };
  }
}

export async function searchMonidJobs(raw: MonidJobSearchInput & { approvedQuoteUsd: number }): Promise<MonidJobsSearch> {
  const input = monidJobsInputSchema.parse(raw);
  const approved = z.number().finite().nonnegative().max(MONID_MAX_BATCH_QUOTE_USD).parse(raw.approvedQuoteUsd);
  return withMonid(async (client, signal) => {
    const now = new Date();
    const plans = plansFor(input, now);
    const quote = await inspectPlans(client, signal, plans);
    if (!quote.ready || quote.quotedCostUsd > approved + 0.00000001) throw new ActionError("The current quote is unavailable, exceeds your approval, or exceeds $0.05. No paid run started; get a fresh quote.");
    const results = await Promise.all(plans.map((plan, index) => {
      const quoted = quote.runs[index];
      if (quoted.quotedCostUsd === null) {
        return Promise.resolve({
          posts: [] as MonidJobsSearch["posts"],
          run: { source: plan.source, costUsd: 0, quotedCostUsd: 0, error: quoted.error ?? "Skipped because the current schema or price could not be verified." },
        });
      }
      return runPlan(client, signal, plan, quoted.quotedCostUsd);
    }));
    const runs = results.map((result) => result.run);
    const seen = new Set<string>();
    const nowMs = Date.now();
    const posts = results.flatMap((result) => result.posts).filter((post) => {
      if (!isWithinLast24Hours(post.postedAt, nowMs)) return false;
      const identity = `${post.source}:${post.externalId}`;
      if (seen.has(identity)) return false;
      seen.add(identity);
      return true;
    });
    return { posts, runs, quotedCostUsd: quote.quotedCostUsd, costUsd: Number(runs.reduce((sum, run) => sum + (run.costUsd ?? 0), 0).toFixed(8)), costIncomplete: runs.some((run) => run.costUsd === null) };
  });
}
