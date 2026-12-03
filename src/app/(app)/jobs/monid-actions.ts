"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { action, ActionError } from "@/lib/action";
import { discoveredOpportunitySchema } from "@/lib/discovery";
import { loadJobSearchConfig } from "@/lib/job-search/config";
import { loadProfileJobKeywords } from "@/lib/job-search/profile-keywords-data";
import { monidJobsInputSchema } from "@/lib/monid-job-search";
import { quoteMonidJobs, searchMonidJobs } from "@/lib/monid-jobs";
import { externalPostingInputSchema } from "@/lib/opportunities";
import { saveDiscoveredOpportunity } from "@/lib/opportunities-data";
import { applySecretChange, JOB_SOURCE_KEY } from "@/lib/secrets";
import { loadSettings, saveSettings } from "@/lib/settings-data";

const fields = externalPostingInputSchema.shape;

/** Saves an encrypted Monid API key right from Find jobs. Never returns the key to the browser. */
export const saveMonidApiKey = action(
  z.object({
    value: z.string().trim().min(1, "Paste your Monid API key first.").max(1000),
  }),
  async ({ value }, { toast }) => {
    const current = await loadSettings();
    await saveSettings({
      monidKeyEnc: applySecretChange(JOB_SOURCE_KEY, current.monidKeyEnc, { action: "set", value }),
    });
    revalidatePath("/jobs");
    revalidatePath("/settings");
    toast("Saved Monid API key (encrypted).");
    return { keyState: "set" as const };
  },
);

/** Free inspection only. A daily estimate never schedules searches or spends credits. */
export const getMonidQuote = action(
  monidJobsInputSchema.extend({
    query: z.string().trim().max(200).optional().default(""),
    runsPerDay: z.number().int().min(1).max(1000).default(5),
  }),
  async ({ runsPerDay, query, ...rest }) => {
    const resolvedQuery = query || (await loadProfileJobKeywords()).query;
    if (!resolvedQuery) {
      throw new ActionError("Enter keywords or add skills/a resume in your Profile first.");
    }
    const quote = await quoteMonidJobs({ ...rest, query: resolvedQuery });
    return { ...quote, runsPerDay, dailyCostUsd: Number((quote.quotedCostUsd * runsPerDay).toFixed(8)), resolvedQuery };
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
