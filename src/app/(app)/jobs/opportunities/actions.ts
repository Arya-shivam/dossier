"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { action } from "@/lib/action";
import { opportunityCategorySchema } from "@/lib/opportunities";
import { dismissExternalOpportunity, setOpportunityCategory } from "@/lib/opportunities-data";

const id = z.string().min(1).max(100);

export const changeOpportunityCategory = action(
  z.object({ id, category: opportunityCategorySchema }),
  async ({ id, category }, { toast }) => {
    await setOpportunityCategory(id, category);
    revalidatePath("/jobs/opportunities");
    revalidatePath("/applications/[id]", "page");
    toast("Category saved.");
    return null;
  },
);

export const dismissOpportunity = action(z.object({ id }), async ({ id }, { toast }) => {
  await dismissExternalOpportunity(id);
  revalidatePath("/jobs/opportunities");
  toast("Opportunity dismissed.");
  return null;
});
