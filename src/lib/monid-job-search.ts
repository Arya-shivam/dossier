import { z } from "zod";

import { DISCOVERY_SOURCES, type DiscoveredOpportunity, type DiscoverySource } from "@/lib/discovery";

export const MONID_CHANNELS: readonly { id: DiscoverySource; label: string; description: string }[] = [
  { id: "x", label: "X", description: "Hiring posts; review and split advertised roles." },
  { id: "linkedin", label: "LinkedIn", description: "Dedicated LinkedIn job search." },
  { id: "indeed", label: "Indeed", description: "Dedicated Indeed job search." },
  { id: "careers", label: "Company careers", description: "Indexed company careers and job pages." },
  { id: "greenhouse", label: "Greenhouse", description: "Indexed Greenhouse job boards." },
  { id: "lever", label: "Lever", description: "Indexed Lever job boards." },
  { id: "ashby", label: "Ashby", description: "Indexed Ashby job boards." },
  { id: "job-portal", label: "Other job portals", description: "Indexed Glassdoor, Monster, ZipRecruiter, Naukri, Wellfound, Dice and YC jobs." },
];

export const MONID_RESULTS_PER_SOURCE = 10;
export const MONID_MAX_BATCH_QUOTE_USD = 0.05;
export const monidJobsInputSchema = z.object({
  query: z.string().trim().min(1).max(200),
  location: z.string().trim().max(100).optional(),
  country: z.string().trim().regex(/^[a-zA-Z]{2}$/, "Use a two-letter country code.").transform((value) => value.toLowerCase()).optional(),
  sources: z.array(z.enum(DISCOVERY_SOURCES)).min(1).max(DISCOVERY_SOURCES.length)
    .refine((sources) => new Set(sources).size === sources.length, "Select each source only once."),
});
export type MonidJobSearchInput = z.output<typeof monidJobsInputSchema>;
export type MonidJobsQuote = {
  runs: { source: DiscoverySource; quotedCostUsd: number | null; error?: string }[];
  quotedCostUsd: number;
  ready: boolean;
};
export type MonidJobsSearch = {
  posts: DiscoveredOpportunity[];
  runs: { source: DiscoverySource; runId?: string; costUsd: number | null; quotedCostUsd: number; error?: string }[];
  costUsd: number;
  quotedCostUsd: number;
  costIncomplete: boolean;
};
