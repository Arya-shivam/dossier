import { z } from "zod";

import { canonicalXSourceUrl, opportunityTargetSchema, safeOpportunityUrl } from "@/lib/discovery";
import type { OpportunityMetadata } from "@/lib/opportunities";
import { MONID_RESULTS_PER_SOURCE } from "@/lib/monid-job-search";


/** Original source evidence, not a generated job description or application destination. */
export type MonidXPost = {
  postId: string;
  sourceUrl: string;
  text: string;
  author: string;
  postedAt?: string;
};


const providerPostSchema = z.object({
  id: z.string().regex(/^[1-9][0-9]{0,24}$/),
  url: z.string().max(2000),
  text: z.string().min(1).max(100_000).refine((text) => text.trim().length > 0),
  authorUsername: z.string().nullable().optional(),
  authorName: z.string().max(300).nullable().optional(),
  createdUtc: z.number().int().nonnegative().max(253402300799).nullable().optional(),
}).refine((post) => canonicalXSourceUrl(post.url, post.id) !== null);

/** Upper bound for one cursorless X search page now that AnyAPI /twitter.search no longer accepts a `limit` parameter. */
export const MONID_X_MAX_PAGE_ITEMS = 50;

const providerOutputSchema = z.object({
  found: z.boolean(),
  data: z.object({ items: z.array(providerPostSchema).max(MONID_X_MAX_PAGE_ITEMS) }).nullable().optional(),
  error: z.unknown().optional(),
  success: z.boolean().optional(),
}).refine((output) => output.error == null && output.success !== false)
  .refine((output) => output.found ? output.data !== null && output.data !== undefined : !output.data?.items.length);

/** Reject malformed/over-limit pages rather than fetching a cursor; cap a valid single page to MONID_RESULTS_PER_SOURCE. */
export function normalizeMonidPosts(value: unknown): MonidXPost[] {
  const parsed = providerOutputSchema.safeParse(value);
  if (!parsed.success) throw new Error("Monid returned an invalid or over-limit X response. No results were saved.");
  const seen = new Set<string>();
  return (parsed.data.data?.items ?? []).flatMap((post) => {
    if (seen.has(post.id)) return [];
    seen.add(post.id);
    const username = post.authorUsername?.replace(/^@/, "");
    return [{
      postId: post.id,
      sourceUrl: canonicalXSourceUrl(post.url, post.id)!,
      text: post.text,
      author: username && /^[a-zA-Z0-9_]{1,15}$/.test(username) ? `@${username}` : post.authorName?.trim() || "Unknown author",
      ...(post.createdUtc != null ? { postedAt: new Date(post.createdUtc * 1000).toISOString() } : {}),
    }];
  }).slice(0, MONID_RESULTS_PER_SOURCE);
}

const roleNoun = /\b(?:engineer|developer|designer|researcher|scientist|manager|analyst|architect|recruiter|writer|intern|specialist|consultant|accountant|marketer|sales|support|operations)\b/i;

/** Conservative suggestions only: users must review/split ambiguous or unrecognized roles. */
export function suggestMonidRoles(post: MonidXPost): string[] {
  const titles: string[] = [];
  for (const raw of post.text.split(/\r?\n/)) {
    let line = raw.trim().replace(/https?:\/\/\S+/g, "").replace(/(^|\s)#[\p{L}\p{N}_]+/gu, "$1").replace(/^[^\p{L}\p{N}]+/u, "").trim();
    if (!line || /@/.test(line)) continue;
    const hiring = /^(?:(?:we(?:'re|’re| are)|we are actively|now)\s+)?(?:hiring|looking for|seeking)(?:\s+for)?[\s:!|–—-]*(?:an?\s+)?/i;
    const labeled = /^(?:role|position|job title)\s*:\s*/i;
    const namedOpening = /(?:job opening(?: here)?|click to apply)\s*:\s*(.+)$/i.exec(line);
    const explicit = hiring.test(line) || labeled.test(line) || Boolean(namedOpening);
    if (namedOpening) line = namedOpening[1];
    line = line.replace(hiring, "").replace(labeled, "").trim();
    // A bare, short role heading is useful; prose about a role is not a title.
    if (!roleNoun.test(line) || line.length > 150 || line.split(/\s+/).length > 16) continue;
    if (!explicit && /[.!?:]|\b(?:you|your|our|must|experience|work|years|looking|hiring|join|need|the)\b/i.test(line)) continue;
    line = line.replace(/\s+(?:at|for|based in)\s+.+$/i, "").replace(/\s+(?:apply(?: here)?|applications?)[\s:–—-]*$/i, "").replace(/[\s.!:;–—-]+$/, "").trim();
    // Split only when each side explicitly names a role; never invent an implied noun.
    const parts = line.split(/\s+(?:and|&)\s+|\s*;\s*/i);
    const candidates = parts.length > 1 && parts.every((part) => roleNoun.test(part)) ? parts : [line];
    for (const candidate of candidates) {
      if (candidate && !titles.some((title) => title.toLowerCase() === candidate.toLowerCase())) titles.push(candidate);
    }
  }
  return titles;
}

/** Published destinations only. No URL expansion, inferred author DM, or network requests. */
export function monidTargets(post: MonidXPost): OpportunityMetadata["targets"] {
  const targets: OpportunityMetadata["targets"] = [];
  const seen = new Set<string>();
  const add = (target: OpportunityMetadata["targets"][number]) => {
    const key = JSON.stringify(target);
    if (targets.length < 20 && !seen.has(key) && opportunityTargetSchema.safeParse(target).success) {
      seen.add(key);
      targets.push(target);
    }
  };
  const emailText = post.text.replace(/https?:\/\/[^\s<>"']+/g, "");
  for (const match of emailText.matchAll(/[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z]{2,}/g)) {
    const before = emailText.slice(Math.max(0, match.index - 150), match.index).split(/\r?\n/);
    const currentLine = before.at(-1) ?? "";
    const context = currentLine.trim() ? currentLine : before.at(-2) ?? "";
    if (/\b(?:apply|application|resume|cv|send|email|contact|interested)\b/i.test(context)) add({ kind: "email", address: match[0] });
  }
  for (const match of post.text.matchAll(/https?:\/\/[^\s<>"']+/g)) {
    let raw = match[0].replace(/[.,!?:;]+$/, "");
    while (raw.endsWith(")") && raw.split(")").length > raw.split("(").length) raw = raw.slice(0, -1);
    const url = safeOpportunityUrl(raw);
    if (!url || canonicalXSourceUrl(url, post.postId)) continue;
    const before = post.text.slice(Math.max(0, match.index - 100), match.index);
    const context = before.split(/https?:\/\/\S+/).at(-1) ?? "";
    const parsed = new URL(url);
    if (/^(?:www\.)?(?:x\.com|twitter\.com)$/.test(parsed.hostname)) {
      if (parsed.pathname.startsWith("/messages/") && /\b(?:dm|direct message|message)\b/i.test(context)) add({ kind: "dm", url });
    } else if (/\bcareers?(?: page)?\s*[:–—-]?\s*$/i.test(context) || /(?:^|[./_-])careers?(?:[./_?-]|$)/i.test(`${parsed.hostname}${parsed.pathname}`)) {
      add({ kind: "careers", url });
    } else if (/\b(?:apply|application form|application link|job opening)\b[^\n]*\n?\s*$/i.test(context) || /^(?:forms\.gle|docs\.google\.com)$/.test(parsed.hostname) && /\b(?:apply|application|form)\b/i.test(context)) {
      const isForm = /\bapplication form\b/i.test(context) || parsed.hostname === "forms.gle" || (parsed.hostname === "docs.google.com" && parsed.pathname.startsWith("/forms/"));
      add({ kind: isForm ? "form" : "careers", url });
    }
  }
  return targets;
}
