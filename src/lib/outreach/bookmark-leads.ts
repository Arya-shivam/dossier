import type { BookmarkStatus, ColdEmailStatus } from "@/generated/prisma/enums";

export type BookmarkLeadInput = {
  id: string;
  tweetId: string;
  authorHandle: string;
  authorName: string;
  url: string;
  text: string;
  category: string;
  summary: string;
  actionHint: string;
  status: BookmarkStatus;
  bookmarkedAt: Date | null;
};

export type ExistingOutreachRef = {
  id: string;
  toEmail: string;
  status: ColdEmailStatus;
  sentAt: Date | null;
  repliedAt: Date | null;
};

export type BookmarkHiringLead = {
  bookmarkId: string;
  tweetId: string;
  authorHandle: string;
  authorName: string;
  recipientName: string;
  url: string;
  headline: string;
  text: string;
  emails: string[];
  primaryEmail: string;
  company: string;
  role: string;
  category: string;
  bookmarkStatus: BookmarkStatus;
  bookmarkedAt: string | null;
  /** Latest matching ColdEmail record by recipient email, if already drafted/sent. */
  outreach: {
    id: string;
    status: ColdEmailStatus;
    sentAt: string | null;
    repliedAt: string | null;
  } | null;
};

const HIRING_SIGNAL_PATTERN =
  /\b(hiring|we'?re\s+hiring|open\s+roles?|looking\s+for\s+(?:a|an|our|founding|senior|staff|junior|full[- ]?stack|backend|frontend|ai|ml|software|product)|join\s+(?:our|the)\s+team|send\s+(?:me\s+|us\s+)?(?:your\s+)?(?:resume|cv|portfolio|github)|email\s+(?:me\s+|us\s+)?(?:your\s+)?(?:resume|cv)|founding\s+engineer|intern(?:ship)?|apply\s+(?:at|via|by|to)|reach\s+out\s+(?:at|to)|dm\s+or\s+email)\b/i;

const GENERIC_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.co.in",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "icloud.com",
  "me.com",
  "proton.me",
  "protonmail.com",
  "hey.com",
  "fastmail.com",
  "pm.me",
  "aol.com",
  "zoho.com",
]);

const IGNORED_EMAIL_DOMAINS = new Set([
  "example.com",
  "example.org",
  "example.net",
  "domain.com",
  "email.com",
  "test.com",
  "company.com",
]);

const IGNORED_LOCAL_PARTS = /^(no[-_.]?reply|donotreply|bounce|mailer[-_.]?daemon)$/i;

const STANDARD_EMAIL_RE = /\b([a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)\b/gi;

const OBFUSCATED_EMAIL_RE =
  /\b([a-z0-9][a-z0-9._%+-]{0,63})\s*(?:\[\s*at\s*\]|\(\s*at\s*\)|\{\s*at\s*\})\s*([a-z0-9][a-z0-9-]*(?:(?:\.|\s*(?:\[\s*dot\s*\]|\(\s*dot\s*\)|\{\s*dot\s*\})\s*)[a-z0-9][a-z0-9-]*)+)\b/gi;

const ROLE_PATTERN =
  /\b((?:founding|staff|principal|lead|senior|sr\.?|junior|jr\.?|associate)?\s*(?:full[- ]?stack|back[- ]?end|front[- ]?end|software|systems|platform|infra(?:structure)?|devops|site\s+reliability|sre|data|ml|ai|machine\s+learning|applied\s+ai|mobile|ios|android|security|product|design)\s+(?:engineer|developer|intern|designer|manager)(?:\s+intern)?)\b/i;

const COMPANY_IN_TEXT_PATTERN =
  /\b(?:hiring\s+at|join(?:ing)?|building|team\s+at|roles?\s+at)\s+([A-Z][A-Za-z0-9&.-]{1,30}(?:\s+[A-Z][A-Za-z0-9&.-]{1,20})?)/;

const SECOND_LEVEL_TLDS = new Set(["co", "com", "org", "net", "ac", "gov", "edu"]);

function isValidLeadEmail(raw: string): boolean {
  const email = raw.trim().toLowerCase();
  const at = email.indexOf("@");
  if (at <= 0) return false;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (!domain.includes(".") || domain.endsWith(".")) return false;
  const tld = domain.split(".").pop() ?? "";
  if (tld.length < 2 || /^\d+$/.test(tld)) return false;
  if (IGNORED_EMAIL_DOMAINS.has(domain)) return false;
  if (IGNORED_LOCAL_PARTS.test(local)) return false;
  // Filter out common image/file extensions mistaken for TLDs (e.g. icon@2x.png)
  if (/^(png|jpe?g|gif|svg|webp|mp4|pdf|zip)$/.test(tld)) return false;
  return true;
}

/** Extracts deduplicated contact email addresses from post text, including `[at]` / `(at)` obfuscations. */
export function extractEmailsFromText(text: string): string[] {
  if (!text) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  const push = (candidate: string) => {
    const cleaned = candidate.replace(/[.,;:!?)\]}]+$/, "").trim().toLowerCase();
    if (!isValidLeadEmail(cleaned) || seen.has(cleaned)) return;
    seen.add(cleaned);
    found.push(cleaned);
  };

  for (const match of text.matchAll(STANDARD_EMAIL_RE)) {
    if (match[1]) push(match[1]);
  }
  for (const match of text.matchAll(OBFUSCATED_EMAIL_RE)) {
    const local = match[1];
    const domain = match[2]?.replace(/\s*(?:\[\s*dot\s*\]|\(\s*dot\s*\)|\{\s*dot\s*\})\s*/gi, ".").replace(/\s+/g, "");
    if (local && domain) push(`${local}@${domain}`);
  }
  return found;
}

/** True when a bookmark is classified as `job` or clearly describes an open hiring opportunity. */
export function isHiringBookmark(input: { category: string; text: string; summary: string }): boolean {
  if (input.category.trim().toLowerCase() === "job") return true;
  return HIRING_SIGNAL_PATTERN.test(`${input.summary}\n${input.text}`);
}

function titleCase(word: string): string {
  if (!word) return "";
  if (word.length <= 2) return word.toUpperCase();
  return word[0]!.toUpperCase() + word.slice(1).toLowerCase();
}

/** Infers a likely company name from a custom email domain or hiring text. */
export function inferCompanyFromLead(input: { email: string; text: string }): string {
  const domain = input.email.split("@")[1]?.toLowerCase() ?? "";
  if (domain && !GENERIC_EMAIL_DOMAINS.has(domain)) {
    const parts = domain.split(".").filter(Boolean);
    if (parts.length >= 2) {
      let idx = parts.length - 2;
      if (idx > 0 && SECOND_LEVEL_TLDS.has(parts[idx]!)) idx--;
      const root = parts[idx] ?? "";
      if (root && !/^(mail|jobs|careers|hire|hiring|apply|work|try|get|use|join)$/.test(root)) {
        return root
          .split(/[-_]+/)
          .filter(Boolean)
          .map(titleCase)
          .join(" ");
      }
    }
  }
  const textMatch = COMPANY_IN_TEXT_PATTERN.exec(input.text);
  if (textMatch?.[1]) {
    const candidate = textMatch[1].trim();
    if (!/^(Our|The|A|An|My|This|That|Us|Me|Here|Remote|Full)$/i.test(candidate)) {
      return candidate;
    }
  }
  return "";
}

/** Infers a target role phrase from the tweet text when present. */
export function inferRoleFromText(text: string): string {
  const match = ROLE_PATTERN.exec(text);
  if (!match?.[1]) return "";
  return match[1].replace(/\s+/g, " ").trim();
}

/** Cleans an X display name into a recipient name (strips emojis, taglines after `|` / `-` / `•`, handles). */
export function inferRecipientName(authorName: string, authorHandle: string): string {
  const cleaned = authorName
    .split(/[|•·—–]/)[0]!
    .replace(/\([^)]*\)/g, "")
    .replace(/@\w+/g, "")
    .replace(/[^\p{L}\p{N}\s'.-]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned && cleaned.length <= 40) return cleaned;
  return authorHandle.replace(/^@/, "").trim();
}

function buildHeadline(summary: string, text: string): string {
  const trimmedSummary = summary.trim();
  if (trimmedSummary) return trimmedSummary;
  const firstLine = text
    .replace(/https?:\/\/\S+/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) return text.slice(0, 120);
  return firstLine.length > 130 ? `${firstLine.slice(0, 127).trimEnd()}…` : firstLine;
}

/**
 * Filters synced X Bookmarks down to hiring posts that include at least one contact email address,
 * enriches each with inferred metadata, and attaches existing ColdEmail tracking status.
 */
export function extractBookmarkHiringLeads(
  bookmarks: readonly BookmarkLeadInput[],
  existingOutreach: readonly ExistingOutreachRef[],
): BookmarkHiringLead[] {
  const outreachByEmail = new Map<string, ExistingOutreachRef>();
  const rank = (status: ColdEmailStatus): number => {
    if (status === "REPLIED") return 4;
    if (status === "SENT") return 3;
    if (status === "DRAFT") return 2;
    return 1;
  };
  for (const record of existingOutreach) {
    const key = record.toEmail.trim().toLowerCase();
    if (!key) continue;
    const prev = outreachByEmail.get(key);
    if (!prev || rank(record.status) > rank(prev.status)) {
      outreachByEmail.set(key, record);
    }
  }

  const leads: BookmarkHiringLead[] = [];
  for (const b of bookmarks) {
    if (!isHiringBookmark(b)) continue;
    const emails = extractEmailsFromText(`${b.text}\n${b.summary}`);
    if (emails.length === 0) continue;

    const primaryEmail = emails[0]!;
    const matchedOutreach = emails.map((e) => outreachByEmail.get(e)).find(Boolean) ?? null;

    leads.push({
      bookmarkId: b.id,
      tweetId: b.tweetId,
      authorHandle: b.authorHandle,
      authorName: b.authorName,
      recipientName: inferRecipientName(b.authorName, b.authorHandle),
      url: b.url,
      headline: buildHeadline(b.summary, b.text),
      text: b.text,
      emails,
      primaryEmail,
      company: inferCompanyFromLead({ email: primaryEmail, text: b.text }),
      role: inferRoleFromText(b.text),
      category: b.category || "job",
      bookmarkStatus: b.status,
      bookmarkedAt: b.bookmarkedAt ? b.bookmarkedAt.toISOString() : null,
      outreach: matchedOutreach
        ? {
            id: matchedOutreach.id,
            status: matchedOutreach.status,
            sentAt: matchedOutreach.sentAt ? matchedOutreach.sentAt.toISOString() : null,
            repliedAt: matchedOutreach.repliedAt ? matchedOutreach.repliedAt.toISOString() : null,
          }
        : null,
    });
  }

  return leads;
}
