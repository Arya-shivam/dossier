import type { ReplyKind } from "@/generated/prisma/enums";
import type { EmailView } from "./inbox-data";

export type NormalizedEmailCategory =
  | "job_reply"
  | "cold_reply"
  | "important"
  | "personal"
  | "finance"
  | "security"
  | "noise"
  | "uncategorized";

export type EmailCategoryMeta = {
  id: NormalizedEmailCategory;
  label: string;
  dotClass: string;
  badgeClass: string;
  sortOrder: number;
};

export const EMAIL_CATEGORY_META: Record<NormalizedEmailCategory, EmailCategoryMeta> = {
  job_reply: {
    id: "job_reply",
    label: "Job / Application",
    dotClass: "bg-faint",
    badgeClass: "border-line text-muted",
    sortOrder: 1,
  },
  cold_reply: {
    id: "cold_reply",
    label: "Cold Outreach",
    dotClass: "bg-faint",
    badgeClass: "border-line text-muted",
    sortOrder: 2,
  },
  important: {
    id: "important",
    label: "Important",
    dotClass: "bg-faint",
    badgeClass: "border-line text-muted",
    sortOrder: 3,
  },
  personal: {
    id: "personal",
    label: "Personal",
    dotClass: "bg-faint",
    badgeClass: "border-line text-muted",
    sortOrder: 4,
  },
  finance: {
    id: "finance",
    label: "Finance",
    dotClass: "bg-faint",
    badgeClass: "border-line text-muted",
    sortOrder: 5,
  },
  security: {
    id: "security",
    label: "Security",
    dotClass: "bg-error",
    badgeClass: "border-line text-muted",
    sortOrder: 6,
  },
  uncategorized: {
    id: "uncategorized",
    label: "Inbox",
    dotClass: "bg-faint",
    badgeClass: "border-line text-muted",
    sortOrder: 7,
  },
  noise: {
    id: "noise",
    label: "Noise / Promo",
    dotClass: "bg-faint",
    badgeClass: "border-line text-muted",
    sortOrder: 8,
  },
};

export const REPLY_KIND_BADGE: Record<ReplyKind, { label: string; className: string }> = {
  INTERVIEW: { label: "Interview", className: "border-mint bg-mint/15 text-ink font-medium" },
  OFFER: { label: "Offer", className: "border-mint bg-mint/15 text-ink font-medium" },
  QUESTION: { label: "Question", className: "border-line text-ink font-medium" },
  REJECTION: { label: "Rejection", className: "border-line bg-hover text-muted" },
  ACKNOWLEDGEMENT: { label: "Acknowledgement", className: "border-line bg-hover text-muted" },
  OTHER: { label: "Update", className: "border-line bg-hover/60 text-muted" },
};

/**
 * Resolves a stable, display-ready category key for any synced email,
 * falling back cleanly when linked to an application/cold email or not yet AI-classified.
 */
export function resolveEmailCategory(email: Pick<EmailView, "category" | "useful" | "application" | "coldEmailId">): NormalizedEmailCategory {
  const raw = email.category?.trim().toLowerCase() ?? "";
  if (raw === "job_reply" || raw === "job" || raw === "recruiter") return "job_reply";
  if (raw === "cold_reply" || raw === "outreach") return "cold_reply";
  if (raw === "important") return "important";
  if (raw === "personal") return "personal";
  if (raw === "finance" || raw === "billing" || raw === "receipt") return "finance";
  if (raw === "security" || raw === "otp" || raw === "alert") return "security";
  if (raw === "noise" || raw === "promo" || raw === "newsletter") return "noise";

  if (email.application) return "job_reply";
  if (email.coldEmailId) return "cold_reply";
  if (email.useful === false) return "noise";
  return "uncategorized";
}

export function getEmailCategoryMeta(email: Pick<EmailView, "category" | "useful" | "application" | "coldEmailId">): EmailCategoryMeta {
  return EMAIL_CATEGORY_META[resolveEmailCategory(email)];
}
