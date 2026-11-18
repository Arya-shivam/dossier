import { z } from "zod";

export const DISCOVERY_SOURCES = ["x", "linkedin", "indeed", "careers", "greenhouse", "lever", "ashby", "job-portal"] as const;
export const discoverySourceSchema = z.enum(DISCOVERY_SOURCES);
export type DiscoverySource = z.output<typeof discoverySourceSchema>;

/** Public links for a person, never instructions to fetch a page on the server. */
export function safeOpportunityUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || (url.port && url.port !== "80" && url.port !== "443")) return null;
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    if (!host.includes(".") || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host.includes(":")) return null;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      const [a, b] = host.split(".").map(Number);
      if (a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0)) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19))) return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

const targetUrlSchema = z.string().trim().max(2000).refine((value) => safeOpportunityUrl(value) !== null, "Use a public http(s) application address.");
export const opportunityTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal(["form", "careers", "dm"]), url: targetUrlSchema }),
  z.object({ kind: z.literal("email"), address: z.email().max(254) }),
]);

/** Twitter aliases and tracking parameters never create another identity. */
export function canonicalXSourceUrl(value: string, postId: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    if (!/^(?:(?:www|mobile)\.)?(?:x\.com|twitter\.com)$/.test(url.hostname.toLowerCase())) return null;
    const match = /^\/(?:[a-zA-Z0-9_]{1,15}\/status|i\/web\/status)\/([1-9][0-9]{0,24})\/?$/.exec(url.pathname);
    return match?.[1] === postId ? `https://x.com/i/web/status/${postId}` : null;
  } catch {
    return null;
  }
}

export const discoveredOpportunitySchema = z.strictObject({
  source: discoverySourceSchema,
  externalId: z.string().trim().min(1).max(2000),
  sourceUrl: targetUrlSchema,
  // Keep the evidence snapshot byte-for-byte, including whitespace.
  text: z.string().min(1).max(100_000).refine((value) => value.trim().length > 0, "Supply the source evidence."),
  author: z.string().max(300),
  postedAt: z.iso.datetime({ offset: true }).optional(),
  title: z.string().trim().min(1).max(500).optional(),
  company: z.string().trim().max(300).optional(),
  location: z.string().trim().max(300).optional(),
  targets: z.array(opportunityTargetSchema).max(20).optional(),
  evidenceKind: z.enum(["post", "job", "search-result"]),
}).superRefine((input, ctx) => {
  if (input.source === "x" && (!/^[1-9][0-9]{0,24}$/.test(input.externalId) || !canonicalXSourceUrl(input.sourceUrl, input.externalId) || input.evidenceKind !== "post")) {
    ctx.addIssue({ code: "custom", path: ["sourceUrl"], message: "Use the matching numeric X post identity and permalink." });
  }
});
export type DiscoveredOpportunity = z.output<typeof discoveredOpportunitySchema>;

export function normalizeXOpportunity(post: { postId: string; sourceUrl: string; text: string; author: string; postedAt?: string; targets?: DiscoveredOpportunity["targets"] }): DiscoveredOpportunity {
  return discoveredOpportunitySchema.parse({ source: "x", externalId: post.postId, sourceUrl: canonicalXSourceUrl(post.sourceUrl, post.postId) ?? post.sourceUrl, text: post.text, author: post.author, postedAt: post.postedAt, targets: post.targets, evidenceKind: "post" });
}

/** Strip only known tracking, never identity-bearing query parameters or path case. */
export function canonicalOpportunityUrl(value: string): string | null {
  const safe = safeOpportunityUrl(value);
  if (!safe) return null;
  const url = new URL(safe);
  url.hash = "";
  url.hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:utm_.+|gclid|fbclid|msclkid|mc_cid|mc_eid|gh_src|lever-source|lever-origin)$/i.test(key)) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  return url.toString();
}
