import type { Metadata } from "next";

import { listExternalOpportunities } from "@/lib/opportunities-data";

import { OpportunitiesScreen } from "./opportunities-screen";

export const metadata: Metadata = { title: "Opportunities" };

export default async function OpportunitiesPage() {
  return <OpportunitiesScreen opportunities={await listExternalOpportunities()} />;
}
