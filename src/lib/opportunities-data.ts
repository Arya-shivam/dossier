import "server-only";

import { createHash } from "node:crypto";
import { ActionError } from "@/lib/action";

import { canonicalOpportunityUrl, canonicalXSourceUrl, discoveredOpportunitySchema, type DiscoveredOpportunity } from "@/lib/discovery";
import { prisma } from "@/lib/prisma";
import {
  categorizeOpportunity,
  externalPostingId,
  externalPostingInputSchema,
  externalPostingSchema,
  opportunityCategorySchema,
  parseOpportunityMetadata,
  type ExternalPostingInput,
  type OpportunityCategory,
  type OpportunityMetadata,
} from "@/lib/opportunities";

const externalSources = ["X", "DISCOVERY"] as const;
const normalizedTitle = (title: string) => title.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();

/** Saves one reviewed role, never an application. All repeats preserve the first capture. */
export async function saveDiscoveredOpportunity(raw: DiscoveredOpportunity, roleTitle: string, company?: string, location?: string): Promise<{ postingId: string; dismissed: boolean }> {
  const record = discoveredOpportunitySchema.parse(raw);
  const reviewed = externalPostingInputSchema.pick({ title: true, company: true, location: true }).parse({ title: roleTitle, company, location });
  const generatedRoleKey = `monid-${createHash("sha256").update(normalizedTitle(reviewed.title)).digest("hex")}`;
  if (record.source === "x") {
    const identities = await listExternalPostIdentities(record.externalId);
    const sourceUrl = canonicalXSourceUrl(record.sourceUrl, record.externalId)!;
    if (identities.some((row) => !row.opportunity || row.opportunity.sourceUrl !== sourceUrl)) {
      throw new ActionError("This post has a legacy or inconsistent saved identity. Review its existing opportunity before importing another role.");
    }
    const existing = identities.filter((row) => normalizedTitle(row.title) === normalizedTitle(reviewed.title) || row.opportunity?.roleKey === generatedRoleKey);
    if (existing.length > 1) throw new ActionError("Several saved roles from this post have that title. Review them in Opportunities instead of importing another copy.");
    const suggestedSlug = reviewed.title.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 90) || "role";
    if (!existing.length && identities.some((row) => row.opportunity?.roleKey === suggestedSlug)) {
      throw new ActionError("A saved role from this post already uses that title's legacy identity but has a different reviewed title. Review it in Opportunities instead of importing another copy.");
    }
    const saved = await saveExternalPosting({
      post_id: record.externalId,
      role_key: existing[0]?.opportunity?.roleKey ?? generatedRoleKey,
      source_url: sourceUrl,
      posting_text: record.text,
      author: record.author,
      posted_at: record.postedAt,
      ...reviewed,
      targets: record.targets,
    });
    const posting = await prisma.posting.findUniqueOrThrow({ where: { id: saved.postingId }, select: { dismissedAt: true } });
    return { postingId: saved.postingId, dismissed: posting.dismissedAt !== null };
  }
  const sourceUrl = canonicalOpportunityUrl(record.sourceUrl)!;
  const discoveryKey = createHash("sha256").update(JSON.stringify([sourceUrl, generatedRoleKey])).digest("hex");
  const externalId = createHash("sha256").update(JSON.stringify([record.source, record.externalId, generatedRoleKey])).digest("hex");
  const skills = await prisma.skill.findMany({ select: { name: true }, orderBy: [{ sort: "asc" }, { name: "asc" }] });
  const fit = categorizeOpportunity({ title: reviewed.title, posting_text: record.text }, skills.map((skill) => skill.name));
  const now = new Date();
  const opportunity: OpportunityMetadata = {
    version: 2,
    source: record.source,
    externalId: record.externalId,
    roleKey: generatedRoleKey,
    sourceUrl,
    evidenceKind: record.evidenceKind,
    author: record.author,
    capturedAt: now.toISOString(),
    ...fit,
    targets: record.targets ?? [],
    submissionMode: "manual",
  };
  return prisma.$transaction(async (tx) => {
    await tx.posting.createMany({
      data: [{
        source: "DISCOVERY", externalId, discoveryKey,
        title: reviewed.title, company: reviewed.company ?? record.company ?? "", place: reviewed.location ?? record.location ?? "",
        description: record.text, url: sourceUrl, via: record.source,
        postedAt: record.postedAt ? new Date(record.postedAt) : null,
        complete: record.evidenceKind !== "search-result", savedAt: now, opportunity,
      }],
      skipDuplicates: true,
    });
    const rows = await tx.posting.findMany({ where: { source: "DISCOVERY", OR: [{ externalId }, { discoveryKey }] }, select: { id: true, dismissedAt: true, opportunity: true } });
    if (rows.length !== 1 || !parseOpportunityMetadata(rows[0].opportunity)) throw new ActionError("This discovery conflicts with saved opportunity identities. Review the existing opportunities before saving it again.");
    return { postingId: rows[0].id, dismissed: rows[0].dismissedAt !== null };
  });
}

/** First capture wins: repeats cannot undo dismissal, category decisions or reviewed edits. */
export async function saveExternalPosting(raw: ExternalPostingInput): Promise<{ postingId: string; applicationId: string | null; category: OpportunityCategory; matchedSkills: string[] }> {
  const input = externalPostingSchema.parse(raw);
  const skills = await prisma.skill.findMany({ select: { name: true }, orderBy: [{ sort: "asc" }, { name: "asc" }] });
  const fit = categorizeOpportunity(input, skills.map((skill) => skill.name));
  const now = new Date();
  const opportunity: OpportunityMetadata = {
    version: 1,
    postId: input.post_id,
    roleKey: input.role_key,
    sourceUrl: input.source_url,
    author: input.author ?? "",
    capturedAt: now.toISOString(),
    ...fit,
    targets: input.targets ?? [],
    submissionMode: "manual",
  };
  const externalId = externalPostingId(input);
  const posting = await prisma.$transaction(async (tx) => {
    // ON CONFLICT DO NOTHING also makes simultaneous imports preserve the first snapshot.
    await tx.posting.createMany({
      data: [{
        source: "X",
        externalId,
        title: input.title,
        company: input.company ?? "",
        place: input.location ?? "",
        description: input.posting_text,
        url: input.source_url,
        via: "X",
        postedAt: input.posted_at ? new Date(input.posted_at) : null,
        complete: true,
        savedAt: now,
        opportunity,
      }],
      skipDuplicates: true,
    });
    return tx.posting.findUniqueOrThrow({ where: { source_externalId: { source: "X", externalId } } });
  });
  const metadata = parseOpportunityMetadata(posting.opportunity);
  if (!metadata) throw new Error("This saved opportunity has invalid metadata. Restore it from a valid backup.");
  return { postingId: posting.id, applicationId: posting.applicationId, category: metadata.category, matchedSkills: metadata.matchedSkills };
}

export type ExternalOpportunity = {
  id: string;
  title: string;
  company: string;
  place: string;
  description: string;
  applicationId: string | null;
  opportunity: OpportunityMetadata;
};

export async function listExternalOpportunities(): Promise<ExternalOpportunity[]> {
  const rows = await prisma.posting.findMany({
    where: { source: { in: [...externalSources] }, savedAt: { not: null }, dismissedAt: null },
    orderBy: [{ savedAt: "desc" }, { id: "asc" }],
    select: { id: true, title: true, company: true, place: true, description: true, applicationId: true, opportunity: true },
  });
  return rows.flatMap((row) => {
    const opportunity = parseOpportunityMetadata(row.opportunity);
    return opportunity ? [{ ...row, opportunity }] : [];
  });
}

/** Identity lookup includes dismissed tombstones and application-linked roles. */
export async function listExternalPostIdentities(postId: string) {
  const rows = await prisma.posting.findMany({
    where: { source: "X", OR: [{ externalId: postId }, { externalId: { startsWith: `${postId}:` } }] },
    select: { id: true, externalId: true, title: true, applicationId: true, dismissedAt: true, opportunity: true },
    orderBy: { id: "asc" },
  });
  return rows.map((row) => {
    const metadata = parseOpportunityMetadata(row.opportunity);
    const opportunity = metadata?.version === 1 && metadata.postId === postId && row.externalId === externalPostingId({ post_id: postId, role_key: metadata.roleKey }) ? metadata : null;
    return { ...row, opportunity };
  });
}

export async function setOpportunityCategory(id: string, category: OpportunityCategory): Promise<void> {
  const parsed = opportunityCategorySchema.parse(category);
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Posting" WHERE id = ${id} AND source IN ('X', 'DISCOVERY') FOR UPDATE`;
    const row = await tx.posting.findUnique({ where: { id, source: { in: [...externalSources] } } });
    if (!row) throw new Error("This opportunity is no longer in Dossier.");
    const opportunity = parseOpportunityMetadata(row.opportunity);
    if (!opportunity) throw new Error("This saved opportunity has invalid metadata.");
    await tx.posting.update({ where: { id }, data: { opportunity: { ...opportunity, category: parsed } } });
  });
}

/** Keep the identity tombstone so importing the same role does not resurrect it. */
export async function dismissExternalOpportunity(id: string): Promise<void> {
  await prisma.posting.update({ where: { id, source: { in: [...externalSources] } }, data: { savedAt: null, dismissedAt: new Date() } });
}
