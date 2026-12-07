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


const flatPostSchema = z.object({
  id: z.string().regex(/^[1-9][0-9]{0,24}$/),
  url: z.string().max(2000),
  text: z.string().min(1).max(100_000).refine((text) => text.trim().length > 0),
  authorUsername: z.string().nullable().optional(),
  authorName: z.string().max(300).nullable().optional(),
  createdUtc: z.number().int().nonnegative().max(253402300799).nullable().optional(),
}).refine((post) => canonicalXSourceUrl(post.url, post.id) !== null);

/** Upper bound for one cursorless X search page. */
export const MONID_X_MAX_PAGE_ITEMS = 50;

const flatOutputSchema = z.object({
  found: z.boolean(),
  data: z.object({ items: z.array(flatPostSchema).max(MONID_X_MAX_PAGE_ITEMS) }).nullable().optional(),
  error: z.unknown().optional(),
  success: z.boolean().optional(),
}).refine((output) => output.error == null && output.success !== false)
  .refine((output) => output.found ? output.data !== null && output.data !== undefined : !output.data?.items.length);

const scrapeCreatorsPostSchema = z.object({
  rest_id: z.string().regex(/^[1-9][0-9]{0,24}$/).optional(),
  url: z.string().max(2000).optional(),
  legacy: z.object({
    id_str: z.string().regex(/^[1-9][0-9]{0,24}$/).optional(),
    full_text: z.string().max(100_000).optional(),
    created_at: z.string().max(100).optional(),
  }).optional(),
  note_tweet: z.object({
    note_tweet_results: z.object({
      result: z.object({
        text: z.string().max(100_000).optional(),
      }).optional(),
    }).optional(),
  }).optional(),
  core: z.object({
    user_results: z.object({
      result: z.object({
        core: z.object({
          screen_name: z.string().max(100).optional(),
          name: z.string().max(300).optional(),
        }).optional(),
        legacy: z.object({
          screen_name: z.string().max(100).optional(),
          name: z.string().max(300).optional(),
        }).optional(),
      }).optional(),
    }).optional(),
  }).optional(),
});

const scrapeCreatorsOutputSchema = z.object({
  success: z.boolean().optional(),
  error: z.unknown().optional(),
  posts: z.array(scrapeCreatorsPostSchema).max(MONID_X_MAX_PAGE_ITEMS),
}).refine((output) => output.error == null && output.success !== false);

function parseTwitterDate(raw: string | undefined): string | undefined {
  if (!raw?.trim()) return undefined;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : undefined;
}

function formatAuthor(usernameRaw: string | null | undefined, nameRaw: string | null | undefined): string {
  const username = usernameRaw?.replace(/^@/, "").trim();
  if (username && /^[a-zA-Z0-9_]{1,15}$/.test(username)) return `@${username}`;
  return nameRaw?.trim() || "Unknown author";
}

/** Reject malformed/over-limit pages rather than fetching a cursor; cap a valid single page to MONID_RESULTS_PER_SOURCE. */
export function normalizeMonidPosts(value: unknown): MonidXPost[] {
  if (value && typeof value === "object" && "posts" in value) {
    const parsed = scrapeCreatorsOutputSchema.safeParse(value);
    if (!parsed.success) throw new Error("Monid returned an invalid or over-limit X response. No results were saved.");
    const seen = new Set<string>();
    const normalized: MonidXPost[] = [];
    for (const post of parsed.data.posts) {
      const id = post.rest_id ?? post.legacy?.id_str;
      if (!id) throw new Error("Monid returned an invalid or over-limit X response. No results were saved.");
      const user = post.core?.user_results?.result;
      const screenName = user?.core?.screen_name ?? user?.legacy?.screen_name;
      const name = user?.core?.name ?? user?.legacy?.name;
      const rawUrl = post.url ?? (screenName ? `https://x.com/${screenName}/status/${id}` : `https://x.com/i/web/status/${id}`);
      const sourceUrl = canonicalXSourceUrl(rawUrl, id);
      if (!sourceUrl) throw new Error("Monid returned an invalid or over-limit X response. No results were saved.");
      const fullText = post.note_tweet?.note_tweet_results?.result?.text?.trim()
        ? post.note_tweet.note_tweet_results.result.text
        : post.legacy?.full_text ?? "";
      if (!fullText.trim()) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      const postedAt = parseTwitterDate(post.legacy?.created_at);
      normalized.push({
        postId: id,
        sourceUrl,
        text: fullText,
        author: formatAuthor(screenName, name),
        ...(postedAt ? { postedAt } : {}),
      });
      if (normalized.length >= MONID_RESULTS_PER_SOURCE) break;
    }
    return normalized;
  }

  const parsed = flatOutputSchema.safeParse(value);
  if (!parsed.success) throw new Error("Monid returned an invalid or over-limit X response. No results were saved.");
  const seen = new Set<string>();
  return (parsed.data.data?.items ?? []).flatMap((post) => {
    if (seen.has(post.id)) return [];
    seen.add(post.id);
    return [{
      postId: post.id,
      sourceUrl: canonicalXSourceUrl(post.url, post.id)!,
      text: post.text,
      author: formatAuthor(post.authorUsername, post.authorName),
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
