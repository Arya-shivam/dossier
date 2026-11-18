"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { action, ActionError } from "@/lib/action";
import { discoveredOpportunitySchema } from "@/lib/discovery";
import { loadJobSearchConfig } from "@/lib/job-search/config";
import { monidJobsInputSchema } from "@/lib/monid-job-search";
import { quoteMonidJobs, searchMonidJobs } from "@/lib/monid-jobs";
import { externalPostingInputSchema } from "@/lib/opportunities";
import { saveDiscoveredOpportunity } from "@/lib/opportunities-data";

const fields = externalPostingInputSchema.shape;

/** Free inspection only. A daily estimate never schedules searches or spends credits. */
export const getMonidQuote = action(
  monidJobsInputSchema.extend({ runsPerDay: z.number().int().min(1).max(1000).default(5) }),
  async ({ runsPerDay, ...input }) => {
    const quote = await quoteMonidJobs(input);
    return { ...quote, runsPerDay, dailyCostUsd: Number((quote.quotedCostUsd * runsPerDay).toFixed(8)) };
  },
);

/** Explicit discovery only. The backend re-quotes before any paid channel starts. */
export const runMonidSearch = action(
  monidJobsInputSchema.extend({ approvedQuoteUsd: z.number().finite().nonnegative().max(0.05) }),
  async (input) => {
    if (!(await loadJobSearchConfig()).monidSelected) {
      throw new ActionError("Monid is no longer the selected job source. Choose Monid in job search settings before running a paid search.");
    }
    return searchMonidJobs(input);
  },
);

/** Save one reviewed role; the shared boundary preserves legacy identities and decisions. */
export const saveMonidOpportunity = action(
  z.strictObject({
    post: discoveredOpportunitySchema,
    title: fields.title,
    company: fields.company,
    location: fields.location,
  }),
  async ({ post, title, company, location }, { toast }) => {
    const saved = await saveDiscoveredOpportunity(post, title, company, location);
    revalidatePath("/jobs/opportunities");
    toast(saved.dismissed ? "This role was already dismissed. It stays dismissed; no application was created." : "Opportunity saved or already kept. Existing evidence and decisions stay unchanged; no application was created or sent.");
    return saved;
  },
);
