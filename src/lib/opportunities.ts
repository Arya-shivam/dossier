import { z } from "zod";

import { canonicalOpportunityUrl, canonicalXSourceUrl, discoverySourceSchema, opportunityTargetSchema } from "@/lib/discovery";


export const opportunityCategorySchema = z.enum(["relevant", "possible", "other"]);
export type OpportunityCategory = z.output<typeof opportunityCategorySchema>;

const postIdSchema = z.string().trim().regex(/^[1-9][0-9]{0,24}$/, "Use the numeric X post ID.");
const roleKeyInputSchema = z.string().trim().min(1).max(100);
const roleKeySchema = roleKeyInputSchema.transform((value) => value.toLowerCase().replace(/\s+/g, "-"))
  .pipe(z.string().regex(/^[a-z0-9][a-z0-9._-]{0,99}$/, "Use a stable role key, such as backend-engineer."));


/** Serializable MCP input; the storage boundary applies canonicalization below. */
export const externalPostingInputSchema = z.object({
  post_id: postIdSchema,
  role_key: roleKeyInputSchema,
  source_url: z.string().trim().max(2000),
  posting_text: z.string().trim().min(1).max(100_000),
  author: z.string().trim().max(300).optional(),
  posted_at: z.iso.datetime({ offset: true }).optional(),
  title: z.string().trim().min(1).max(500),
  company: z.string().trim().max(300).optional(),
  location: z.string().trim().max(300).optional(),
  skills: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
  targets: z.array(opportunityTargetSchema).max(20).optional(),
});

export const externalPostingSchema = externalPostingInputSchema.extend({ role_key: roleKeySchema }).superRefine((input, ctx) => {
  if (!canonicalXSourceUrl(input.source_url, input.post_id)) ctx.addIssue({ code: "custom", path: ["source_url"], message: "Use the https X/Twitter permalink matching post_id." });
}).transform((input) => ({ ...input, source_url: canonicalXSourceUrl(input.source_url, input.post_id)! }));
export type ExternalPostingInput = z.input<typeof externalPostingSchema>;

const legacyOpportunityMetadataSchema = z.object({
  version: z.literal(1),
  postId: postIdSchema,
  roleKey: roleKeySchema,
  sourceUrl: z.string().max(2000),
  author: z.string().max(300),
  capturedAt: z.iso.datetime(),
  category: opportunityCategorySchema,
  matchedSkills: z.array(z.string().min(1).max(100)).max(100),
  targets: z.array(opportunityTargetSchema).max(20),
  submissionMode: z.literal("manual"),
}).superRefine((input, ctx) => {
  if (canonicalXSourceUrl(input.sourceUrl, input.postId) !== input.sourceUrl) ctx.addIssue({ code: "custom", path: ["sourceUrl"], message: "Expected a canonical X source permalink." });
});

/** Version 1 stays unchanged on disk; version 2 describes non-X evidence honestly. */
const discoveredOpportunityMetadataSchema = z.object({
  version: z.literal(2),
  source: discoverySourceSchema,
  externalId: z.string().min(1).max(2000),
  roleKey: roleKeySchema,
  sourceUrl: z.string().max(2000),
  evidenceKind: z.enum(["post", "job", "search-result"]),
  author: z.string().max(300),
  capturedAt: z.iso.datetime(),
  category: opportunityCategorySchema,
  matchedSkills: z.array(z.string().min(1).max(100)).max(100),
  targets: z.array(opportunityTargetSchema).max(20),
  submissionMode: z.literal("manual"),
}).superRefine((input, ctx) => {
  if (input.source === "x") ctx.addIssue({ code: "custom", path: ["source"], message: "X opportunities use their existing version 1 metadata." });
  if (canonicalOpportunityUrl(input.sourceUrl) !== input.sourceUrl) ctx.addIssue({ code: "custom", path: ["sourceUrl"], message: "Use a canonical public source URL." });
});

export const opportunityMetadataSchema = z.union([legacyOpportunityMetadataSchema, discoveredOpportunityMetadataSchema]);
export type OpportunityMetadata = z.output<typeof opportunityMetadataSchema>;

export function parseOpportunityMetadata(value: unknown): OpportunityMetadata | null {
  const parsed = opportunityMetadataSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export const externalPostingId = (input: { post_id: string; role_key: string }): string => `${input.post_id}:${input.role_key}`;

/**
 * Lexical overlap, not semantic fit: per-role skill hints must match both the
 * profile and source text. Without role hints, only the role title is evidence;
 * another role in the same shared post must not raise this role's category.
 */
export function categorizeOpportunity(input: { title: string; posting_text: string; skills?: readonly string[] }, profileSkills: readonly string[]): { category: OpportunityCategory; matchedSkills: string[] } {
  const text = (input.skills ? `${input.title}\n${input.posting_text}` : input.title).normalize("NFKC");
  const requested = input.skills ? new Set(input.skills.map((skill) => skill.trim().normalize("NFKC").toLowerCase())) : null;
  const seen = new Set<string>();
  const matchedSkills: string[] = [];
  for (const name of profileSkills) {
    const skill = name.trim().normalize("NFKC");
    const key = skill.toLowerCase();
    if (!skill || skill.length > 100 || seen.has(key) || (requested && !requested.has(key))) continue;
    seen.add(key);
    const escaped = skill.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(^|[^\\p{L}\\p{N}_])${escaped}(?=$|[^\\p{L}\\p{N}_])`, "iu").test(text)) matchedSkills.push(name.trim());
    if (matchedSkills.length === 100) break;
  }
  return { category: matchedSkills.length >= 2 ? "relevant" : matchedSkills.length === 1 ? "possible" : "other", matchedSkills };
}
