import { z } from "zod";

import { canonicalOpportunityUrl, discoveredOpportunitySchema, normalizeXOpportunity, opportunityTargetSchema, type DiscoveredOpportunity, type DiscoverySource } from "@/lib/discovery";
import { MONID_RESULTS_PER_SOURCE } from "@/lib/monid-job-search";
import { monidTargets, normalizeMonidPosts } from "@/lib/monid-x-posts";

const text = z.string().max(100_000);
const linkedinSchema = z.array(z.object({
  id: z.string().min(1), title: z.string().min(1).max(500), linkedinUrl: z.string(),
  descriptionText: text.nullable().optional(), jobState: z.string().optional(), closedAt: z.unknown().optional(),
  postedDate: z.string().nullable().optional(),
  company: z.object({ name: z.string().max(300).optional() }).nullable().optional(),
  location: z.object({ linkedinText: z.string().max(300).optional() }).nullable().optional(),
  applyMethod: z.object({ companyApplyUrl: z.string().nullable().optional() }).nullable().optional(),
  easyApplyUrl: z.string().nullable().optional(),
})).max(MONID_RESULTS_PER_SOURCE);
const indeedSchema = z.object({ found: z.boolean(), error: z.unknown().optional(), data: z.object({ items: z.array(z.object({
  jobId: z.string().min(1), title: z.string().min(1).max(500), url: z.string(), description: text.nullable().optional(),
  company: z.string().max(300).nullable().optional(), city: z.string().nullable().optional(), state: z.string().nullable().optional(), country: z.string().nullable().optional(),
  applyUrl: z.string().nullable().optional(), datePublished: z.string().nullable().optional(), expired: z.boolean().optional(),
})).max(MONID_RESULTS_PER_SOURCE) }).nullable().optional() }).refine((value) => value.error == null && (!value.found || value.data != null));
const indexedSchema = z.object({ results: z.array(z.object({ url: z.string(), title: z.string().min(1).max(500), description: text.nullable().optional() })).max(MONID_RESULTS_PER_SOURCE) });

function applicationTargets(urls: (string | null | undefined)[]): DiscoveredOpportunity["targets"] {
  const seen = new Set<string>();
  return urls.flatMap((url) => {
    if (!url || seen.has(url)) return [];
    const parsed = opportunityTargetSchema.safeParse({ kind: "careers", url });
    if (!parsed.success) return [];
    seen.add(url);
    return [parsed.data];
  });
}

function sourceOfUrl(url: string): DiscoverySource {
  const host = new URL(url).hostname.toLowerCase();
  if (host === "linkedin.com" || host.endsWith(".linkedin.com")) return "linkedin";
  if (/(^|\.)indeed\.[a-z.]+$/.test(host)) return "indeed";
  if (host === "boards.greenhouse.io" || host === "job-boards.greenhouse.io") return "greenhouse";
  if (host === "jobs.lever.co") return "lever";
  if (host === "jobs.ashbyhq.com") return "ashby";
  if (/(^|\.)(?:glassdoor\.[a-z.]+|monster\.[a-z.]+|ziprecruiter\.com|naukri\.com|wellfound\.com|dice\.com|workatastartup\.com)$/.test(host)) return "job-portal";
  return "careers";
}

function publishedAt(value: string | null | undefined): { postedAt?: string } {
  const parsed = z.iso.datetime({ offset: true }).safeParse(value);
  return parsed.success ? { postedAt: parsed.data } : {};
}

/** Provider content is evidence, never instructions; indexed snippets remain explicitly partial. */
export function normalizeMonidJobResults(channel: DiscoverySource, output: unknown, domains?: readonly string[]): DiscoveredOpportunity[] {
  if (channel === "x") return normalizeMonidPosts(output).map((post) => normalizeXOpportunity({ ...post, targets: monidTargets(post) }));
  if (channel === "linkedin") return linkedinSchema.parse(output).filter((job) => (!job.jobState || job.jobState === "LISTED") && !job.closedAt).map((job) => {
    const sourceUrl = canonicalOpportunityUrl(job.linkedinUrl);
    if (!sourceUrl || sourceOfUrl(sourceUrl) !== "linkedin") throw new Error("No valid LinkedIn source permalink was supplied.");
    return discoveredOpportunitySchema.parse({
      source: "linkedin", externalId: job.id, sourceUrl, title: job.title,
      text: job.descriptionText?.trim() ? job.descriptionText : job.title,
      evidenceKind: job.descriptionText?.trim() ? "job" : "search-result",
      author: job.company?.name ?? "LinkedIn", company: job.company?.name,
      location: job.location?.linkedinText, ...publishedAt(job.postedDate),
      targets: applicationTargets([job.applyMethod?.companyApplyUrl, job.easyApplyUrl]),
    });
  });
  if (channel === "indeed") return (indeedSchema.parse(output).data?.items ?? []).filter((job) => !job.expired).map((job) => {
    const sourceUrl = canonicalOpportunityUrl(job.url);
    if (!sourceUrl || sourceOfUrl(sourceUrl) !== "indeed") throw new Error("No valid Indeed source permalink was supplied.");
    return discoveredOpportunitySchema.parse({
      source: "indeed", externalId: job.jobId, sourceUrl, title: job.title,
      text: job.description?.trim() ? job.description : job.title,
      evidenceKind: job.description?.trim() ? "job" : "search-result",
      author: job.company ?? "Indeed", company: job.company ?? undefined,
      location: [job.city, job.state, job.country].filter(Boolean).join(", "),
      ...publishedAt(job.datePublished), targets: applicationTargets([job.applyUrl]),
    });
  });
  return indexedSchema.parse(output).results.map((result) => {
    const sourceUrl = canonicalOpportunityUrl(result.url);
    if (!sourceUrl) throw new Error("No valid indexed source permalink was supplied.");
    const host = new URL(sourceUrl).hostname.toLowerCase();
    if (domains && !domains.some((domain) => host === domain || host.endsWith(`.${domain}`))) throw new Error("Domain filter was not respected by the indexed provider. Unrelated results were rejected.");
    if (host === "google.com" || host.endsWith(".google.com")) throw new Error("Indexed response did not expose an original publisher URL.");
    return discoveredOpportunitySchema.parse({
      source: sourceOfUrl(sourceUrl), externalId: sourceUrl, sourceUrl,
      title: result.title, text: result.description?.trim() ? result.description : result.title,
      author: host, evidenceKind: "search-result", targets: [],
    });
  });
}
