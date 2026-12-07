"use client";

import { ArrowUpRight, Building2, Briefcase, Mail, Paperclip, PenLine, RefreshCw, Send, Sparkles, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Dialog } from "radix-ui";
import { useMemo, useState, useTransition, type ReactNode } from "react";

import { PageContainer, PageHeader } from "@/components/page-header";
import { SyncRangePicker } from "@/components/sync-range-picker";
import { toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ColdEmailStatus } from "@/generated/prisma/enums";
import { cn } from "@/lib/cn";
import {
  createColdEmailAction,
  deleteColdEmailAction,
  draftColdEmailAiAction,
  sendColdEmailAction,
  sendDirectColdEmailAction,
  updateColdEmailAction,
} from "@/lib/daily-briefing/actions";
import { checkInbox } from "@/lib/google/actions";
import type { BookmarkHiringLead } from "@/lib/outreach/bookmark-leads";
import type { SyncRangeInput } from "@/lib/sync-range";

type ColdEmailView = {
  id: string;
  googleAccountId: string | null;
  senderEmail: string | null;
  toName: string;
  toEmail: string;
  company: string;
  role: string;
  subject: string;
  body: string;
  status: ColdEmailStatus;
  sentAt: string | null;
  repliedAt: string | null;
  followUpAt: string | null;
  notes: string;
  replies: { id: string; from: string; summary: string; sentAt: string; fromSpam: boolean }[];
};

type ComposerState = {
  /** Existing ColdEmail draft id when editing a saved draft. */
  draftId?: string;
  /** Source X Bookmark when opened from a hiring lead card. */
  sourceLead?: BookmarkHiringLead;
  googleAccountId: string;
  toName: string;
  toEmail: string;
  company: string;
  role: string;
  context: string;
  subject: string;
  body: string;
  followUpDays: number;
  attachBaseResume: boolean;
  markBookmarkDone: boolean;
};

type LeadFilter = "pending" | "contacted" | "all";

const STATUS_BADGE: Record<ColdEmailStatus, string> = {
  DRAFT: "bg-selected text-ink",
  SENT: "bg-blue-500/15 text-blue-600 dark:text-blue-300",
  REPLIED: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  ARCHIVED: "bg-line text-muted",
};

function relativeDate(iso: string | null): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diffHours = Math.floor((Date.now() - ts) / 3_600_000);
  if (diffHours < 1) return "Just now";
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return `${diffDays}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function defaultSubjectForLead(lead: BookmarkHiringLead): string {
  if (lead.role && lead.company) return `${lead.role} at ${lead.company}`;
  if (lead.role) return `Regarding ${lead.role}`;
  if (lead.company) return `Interested in engineering roles at ${lead.company}`;
  return "";
}

function emptyComposer(
  defaultAccountId: string,
  prefill?: { toEmail: string; toName: string; company: string; role: string; context: string },
): ComposerState {
  return {
    googleAccountId: defaultAccountId,
    toName: prefill?.toName ?? "",
    toEmail: prefill?.toEmail ?? "",
    company: prefill?.company ?? "",
    role: prefill?.role ?? "",
    context: prefill?.context ?? "",
    subject: "",
    body: "",
    followUpDays: 4,
    attachBaseResume: true,
    markBookmarkDone: false,
  };
}

export function OutreachScreen({
  leads,
  records,
  accounts,
  aiReady,
  prefill,
  overview,
}: {
  overview?: ReactNode;
  leads: BookmarkHiringLead[];
  records: ColdEmailView[];
  accounts: { id: string; email: string; isPrimary: boolean }[];
  aiReady: boolean;
  prefill: { toEmail: string; toName: string; company: string; role: string; context: string };
}) {
  const router = useRouter();
  const [busy, startBusy] = useTransition();
  const [drafting, startDrafting] = useTransition();
  const [syncRange, setSyncRange] = useState<SyncRangeInput>({ preset: "14d" });
  const [leadFilter, setLeadFilter] = useState<LeadFilter>("pending");
  const [leadQuery, setLeadQuery] = useState("");
  const [expandedLeads, setExpandedLeads] = useState<Record<string, boolean>>({});
  const [showSourcePost, setShowSourcePost] = useState(true);

  const defaultAccountId = accounts.find((a) => a.isPrimary)?.id ?? accounts[0]?.id ?? "";
  const hasPrefill = Boolean(prefill.toEmail || prefill.context || prefill.company || prefill.role);
  const [composerOpen, setComposerOpen] = useState(hasPrefill);
  const [composer, setComposer] = useState<ComposerState>(() => emptyComposer(defaultAccountId, prefill));

  const patchComposer = (patch: Partial<ComposerState>) => setComposer((prev) => ({ ...prev, ...patch }));

  const openBlankComposer = () => {
    setComposer(emptyComposer(defaultAccountId));
    setComposerOpen(true);
  };

  const openLeadComposer = (lead: BookmarkHiringLead, chosenEmail?: string) => {
    const contextParts = [
      `Hiring post on X by ${lead.authorName || lead.authorHandle}${lead.authorHandle ? ` (${lead.authorHandle})` : ""}`,
      `Link: ${lead.url}`,
      lead.text,
    ];
    setComposer({
      sourceLead: lead,
      googleAccountId: defaultAccountId,
      toName: lead.recipientName,
      toEmail: chosenEmail ?? lead.primaryEmail,
      company: lead.company,
      role: lead.role,
      context: contextParts.join("\n").slice(0, 1900),
      subject: defaultSubjectForLead(lead),
      body: "",
      followUpDays: 4,
      attachBaseResume: true,
      markBookmarkDone: true,
    });
    setShowSourcePost(true);
    setComposerOpen(true);
  };

  const openDraftComposer = (record: ColdEmailView) => {
    setComposer({
      draftId: record.id,
      googleAccountId: record.googleAccountId ?? defaultAccountId,
      toName: record.toName,
      toEmail: record.toEmail,
      company: record.company,
      role: record.role,
      context: record.notes,
      subject: record.subject,
      body: record.body,
      followUpDays: 4,
      attachBaseResume: true,
      markBookmarkDone: false,
    });
    setComposerOpen(true);
  };

  const draftWithAi = () =>
    startDrafting(async () => {
      const res = await draftColdEmailAiAction({
        toName: composer.toName,
        company: composer.company,
        role: composer.role,
        context: composer.context,
      });
      const checked = toastResult(res);
      if (checked.ok && checked.data) {
        patchComposer({ subject: checked.data.subject, body: checked.data.body });
      }
    });

  const saveDraft = () =>
    startBusy(async () => {
      const payload = {
        ...(composer.googleAccountId ? { googleAccountId: composer.googleAccountId } : {}),
        toName: composer.toName,
        toEmail: composer.toEmail,
        company: composer.company,
        role: composer.role,
        subject: composer.subject,
        body: composer.body,
        notes: composer.context,
      };
      const res = composer.draftId
        ? await updateColdEmailAction({ id: composer.draftId, ...payload })
        : await createColdEmailAction({ ...payload, followUpDays: composer.followUpDays });
      if (toastResult(res).ok) {
        setComposerOpen(false);
        router.refresh();
      }
    });

  const sendDirect = () =>
    startBusy(async () => {
      const res = await sendDirectColdEmailAction({
        ...(composer.draftId ? { id: composer.draftId } : {}),
        ...(composer.googleAccountId ? { googleAccountId: composer.googleAccountId } : {}),
        toName: composer.toName,
        toEmail: composer.toEmail,
        company: composer.company,
        role: composer.role,
        subject: composer.subject,
        body: composer.body,
        notes: composer.context,
        followUpDays: composer.followUpDays,
        attachBaseResume: composer.attachBaseResume,
        ...(composer.sourceLead ? { bookmarkId: composer.sourceLead.bookmarkId, markBookmarkDone: composer.markBookmarkDone } : {}),
      });
      if (toastResult(res).ok) {
        setComposerOpen(false);
        router.refresh();
      }
    });

  const sendSavedDraft = (id: string) =>
    startBusy(async () => {
      if (toastResult(await sendColdEmailAction({ id })).ok) router.refresh();
    });

  const archive = (id: string) =>
    startBusy(async () => {
      if (toastResult(await updateColdEmailAction({ id, status: ColdEmailStatus.ARCHIVED })).ok) router.refresh();
    });

  const remove = (id: string) =>
    startBusy(async () => {
      if (toastResult(await deleteColdEmailAction({ id })).ok) router.refresh();
    });

  const checkReplies = () =>
    startBusy(async () => {
      toastResult(await checkInbox({ range: syncRange }));
      router.refresh();
    });

  const leadCounts = useMemo(() => {
    const contacted = leads.filter((l) => l.outreach?.status === ColdEmailStatus.SENT || l.outreach?.status === ColdEmailStatus.REPLIED).length;
    return {
      pending: leads.length - contacted,
      contacted,
      all: leads.length,
    };
  }, [leads]);

  const visibleLeads = useMemo(() => {
    const q = leadQuery.trim().toLowerCase();
    return leads.filter((lead) => {
      const isContacted = lead.outreach?.status === ColdEmailStatus.SENT || lead.outreach?.status === ColdEmailStatus.REPLIED;
      if (leadFilter === "pending" && isContacted) return false;
      if (leadFilter === "contacted" && !isContacted) return false;
      if (!q) return true;
      return (
        lead.primaryEmail.toLowerCase().includes(q) ||
        lead.emails.some((e) => e.includes(q)) ||
        lead.company.toLowerCase().includes(q) ||
        lead.role.toLowerCase().includes(q) ||
        lead.authorName.toLowerCase().includes(q) ||
        lead.authorHandle.toLowerCase().includes(q) ||
        lead.text.toLowerCase().includes(q)
      );
    });
  }, [leads, leadFilter, leadQuery]);

  const canSendDirect = accounts.length > 0 && Boolean(composer.toEmail.trim() && composer.subject.trim() && composer.body.trim());

  return (
    <PageHeader
      title="Outreach"
      description={`${leads.length} hiring ${leads.length === 1 ? "lead" : "leads"} from your bookmarks`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {accounts.length > 0 && (
            <SyncRangePicker
              value={syncRange}
              onChange={setSyncRange}
              disabled={busy}
              ariaLabel="Outreach reply sync range"
            />
          )}
          <Button variant="secondary" onClick={checkReplies} disabled={busy || accounts.length === 0}>
            <RefreshCw size={14} className={cn("mr-1.5", busy && "animate-spin")} />
            {busy ? "Checking…" : "Check replies"}
          </Button>
          {accounts.length === 0 ? (
            <Link href="/settings?section=google" className={buttonClassName("primary", "md", "hover:text-on-primary")}>
              Connect Gmail
            </Link>
          ) : (
            <Button variant="primary" onClick={openBlankComposer}>
              <PenLine size={14} className="mr-1.5" />
              Compose email
            </Button>
          )}
        </div>
      }
    >
      {overview}

      <PageContainer>
        {/* ─── Hiring leads auto-extracted from X Bookmarks ─── */}
        <section aria-label="Hiring leads with emails" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line">
            <div className="flex flex-col gap-1 pb-2">
              <h2 className="font-serif text-section text-ink">Hiring leads from X Bookmarks</h2>
              <div className="-mb-2 flex items-center gap-5 pt-1">
                {(
                  [
                    { id: "pending", label: "To contact", count: leadCounts.pending },
                    { id: "contacted", label: "Contacted", count: leadCounts.contacted },
                    { id: "all", label: "All leads", count: leadCounts.all },
                  ] as const
                ).map((t) => {
                  const active = leadFilter === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setLeadFilter(t.id)}
                      className={cn(
                        "flex cursor-pointer items-center gap-1.5 border-b-2 pb-2.5 text-sm font-medium motion-safe:transition-[color,border-color] motion-safe:duration-200",
                        active ? "border-ink text-ink" : "border-transparent text-muted hover:text-ink",
                      )}
                    >
                      <span>{t.label}</span>
                      <span className={cn("text-xs font-medium tabular-nums motion-safe:transition-colors motion-safe:duration-200", active ? "text-ink" : "text-muted")}>{t.count}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="w-full pb-2.5 sm:w-[260px]">
              <Input
                aria-label="Search hiring leads"
                placeholder="Search email, company, role…"
                value={leadQuery}
                onChange={(e) => setLeadQuery(e.target.value)}
              />
            </div>
          </div>

          {visibleLeads.length === 0 ? (
            <Card className="flex flex-col items-start gap-2">
              <h3 className="text-card text-ink">
                {leads.length === 0 ? "No hiring bookmarks with email addresses yet" : "No hiring leads match this filter"}
              </h3>
              <p className="text-sm text-muted">
                {leads.length === 0
                  ? "Whenever you bookmark an X hiring post that includes a contact email (e.g. founder@company.com or jobs [at] company.io), it will appear here automatically with a 1-click Send email button."
                  : "Switch filter tabs or clear the search box to view other leads."}
              </p>
              {leads.length === 0 && (
                <Link href="/bookmarks" className={buttonClassName("secondary", "sm")}>
                  Go to X Bookmarks
                </Link>
              )}
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {visibleLeads.map((lead) => {
                const isExpanded = Boolean(expandedLeads[lead.bookmarkId]);
                const isLong = lead.text.trim().length > 160;
                return (
                  <article
                    key={lead.bookmarkId}
                    className="flex flex-col justify-between gap-3 rounded-card border border-line-card bg-card p-5 transition-colors hover:border-line-strong"
                  >
                    <div className="flex flex-col gap-2.5">
                      {/* Metadata header: author + relative date + outreach badge */}
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="size-1.5 rounded-full bg-fresh" aria-hidden="true" />
                          <span className="truncate font-semibold text-ink">{lead.authorName || lead.authorHandle || "X post"}</span>
                          {lead.authorHandle && lead.authorHandle !== lead.authorName && (
                            <span className="truncate text-muted">{lead.authorHandle}</span>
                          )}
                          {lead.bookmarkedAt && (
                            <>
                              <span className="text-faint" aria-hidden="true">·</span>
                              <span className="text-muted tabular-nums">{relativeDate(lead.bookmarkedAt)}</span>
                            </>
                          )}
                        </div>
                        {lead.outreach && (
                          <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_BADGE[lead.outreach.status]}`}>
                            {lead.outreach.status === ColdEmailStatus.SENT && lead.outreach.sentAt
                              ? `Sent · ${relativeDate(lead.outreach.sentAt)}`
                              : lead.outreach.status}
                          </span>
                        )}
                      </div>

                      {/* Extracted emails + inferred Company & Role metadata chips */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {lead.emails.map((email) => (
                          <button
                            key={email}
                            type="button"
                            onClick={() => openLeadComposer(lead, email)}
                            title={`Compose email to ${email}`}
                            className="inline-flex items-center gap-1 rounded-[6px] border border-line-field bg-hover px-2 py-0.5 font-mono text-xs font-medium text-ink hover:border-line-strong"
                          >
                            <Mail size={11} className="text-muted" aria-hidden="true" />
                            {email}
                          </button>
                        ))}
                        {lead.company && (
                          <span className="inline-flex items-center gap-1 rounded-[6px] bg-canvas px-2 py-0.5 text-xs text-muted">
                            <Building2 size={11} aria-hidden="true" />
                            {lead.company}
                          </span>
                        )}
                        {lead.role && (
                          <span className="inline-flex items-center gap-1 rounded-[6px] bg-canvas px-2 py-0.5 text-xs text-muted">
                            <Briefcase size={11} aria-hidden="true" />
                            {lead.role}
                          </span>
                        )}
                      </div>

                      {/* Headline + tweet body */}
                      <h3 className="text-field leading-snug font-semibold text-ink text-pretty">{lead.headline}</h3>
                      {lead.text.trim() && lead.text.trim() !== lead.headline && (
                        <div className="flex flex-col gap-1">
                          <p className={cn("whitespace-pre-wrap break-words text-control leading-relaxed text-muted", !isExpanded && "line-clamp-3")}>
                            {lead.text}
                          </p>
                          {isLong && (
                            <button
                              type="button"
                              onClick={() => setExpandedLeads((prev) => ({ ...prev, [lead.bookmarkId]: !prev[lead.bookmarkId] }))}
                              className="self-start text-meta font-medium text-muted hover:text-ink"
                            >
                              {isExpanded ? "Show less" : "Show full post"}
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Footer: Open on X + Send email button */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
                      <a
                        href={lead.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-ink hover:underline underline-offset-2"
                      >
                        Open on X <ArrowUpRight size={12} />
                      </a>
                      <Button variant="primary" size="sm" onClick={() => openLeadComposer(lead)}>
                        <Send size={13} className="mr-1.5" />
                        {lead.outreach?.status === ColdEmailStatus.SENT ? "Send follow-up" : "Send email"}
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* ─── Outreach tracker ─── */}
        <Card className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-field font-medium">Outreach tracker ({records.length})</h2>
            <Button variant="text" size="sm" onClick={openBlankComposer}>
              + Manual cold email
            </Button>
          </div>

          {records.length === 0 ? (
            <p className="py-4 text-sm text-muted">
              No cold emails sent yet. Click <strong>Send email</strong> on any hiring lead above or compose a manual email.
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {records.map((item) => {
                const followUpDue = item.status === ColdEmailStatus.SENT && item.followUpAt && new Date(item.followUpAt) <= new Date();
                return (
                  <li key={item.id} className="flex flex-col gap-2 py-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${STATUS_BADGE[item.status]}`}>{item.status}</span>
                        <span className="text-control font-medium">
                          {item.toName ? `${item.toName} <${item.toEmail}>` : item.toEmail}
                        </span>
                        {item.company && <span className="text-meta text-muted">· {item.company}</span>}
                        {item.role && <span className="text-meta text-muted">· {item.role}</span>}
                        {followUpDue && (
                          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                            Follow-up due
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {item.status === ColdEmailStatus.DRAFT && (
                          <Button variant="secondary" size="sm" onClick={() => openDraftComposer(item)} disabled={busy}>
                            Edit &amp; send
                          </Button>
                        )}
                        {item.status === ColdEmailStatus.DRAFT && accounts.length > 0 && item.subject.trim() && item.body.trim() && (
                          <Button variant="primary" size="sm" onClick={() => sendSavedDraft(item.id)} disabled={busy}>
                            Send via Gmail
                          </Button>
                        )}
                        {item.status !== ColdEmailStatus.ARCHIVED && (
                          <Button variant="secondary" size="sm" onClick={() => archive(item.id)} disabled={busy}>
                            Archive
                          </Button>
                        )}
                        <Button variant="danger-outline" size="sm" onClick={() => remove(item.id)} disabled={busy}>
                          Delete
                        </Button>
                      </div>
                    </div>

                    <div className="text-sm font-medium">{item.subject || "(No subject)"}</div>
                    <p className="line-clamp-3 whitespace-pre-wrap text-meta text-muted">{item.body}</p>
                    <div className="flex flex-wrap gap-3 text-meta text-muted">
                      {item.senderEmail && <span>From: {item.senderEmail}</span>}
                      {item.sentAt && <span>Sent: {new Date(item.sentAt).toLocaleDateString()}</span>}
                      {item.followUpAt && item.status === ColdEmailStatus.SENT && (
                        <span>Follow-up: {new Date(item.followUpAt).toLocaleDateString()}</span>
                      )}
                    </div>

                    {item.replies.length > 0 && (
                      <div className="mt-1 rounded-control border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-meta">
                        <div className="font-medium text-emerald-700 dark:text-emerald-300">Reply received:</div>
                        {item.replies.map((r) => (
                          <div key={r.id} className="mt-0.5">
                            <strong>{r.from}</strong>: {r.summary}
                            {r.fromSpam && <span className="ml-2 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px]">Rescued from Spam</span>}
                          </div>
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </PageContainer>

      {/* ─── In-App Direct Gmail Sender Modal ─── */}
      <Dialog.Root open={composerOpen} onOpenChange={setComposerOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-black/45" />
          <Dialog.Content className="fixed top-1/2 left-1/2 z-50 flex max-h-[90vh] w-[min(660px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-dialog border border-line-popover bg-card p-6 shadow-menu">
            <div className="flex items-start justify-between gap-3">
              <div>
                <Dialog.Title className="font-serif text-section leading-tight text-ink">
                  {composer.draftId ? "Edit & send cold email" : "Send cold email"}
                </Dialog.Title>
                <Dialog.Description className="mt-0.5 text-meta text-muted">
                  Sends directly from your connected Gmail account and watches for replies automatically.
                </Dialog.Description>
              </div>
              <Dialog.Close
                aria-label="Close"
                className="grid size-8 shrink-0 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink"
              >
                <X size={16} />
              </Dialog.Close>
            </div>

            {accounts.length === 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-warning/30 bg-warning-surface px-3.5 py-2.5 text-xs text-warning">
                <span>Connect a Gmail account with send permission to send directly from Almanac.</span>
                <Link href="/settings?section=google" className="font-semibold underline underline-offset-2">
                  Settings → Google
                </Link>
              </div>
            )}

            {/* Original X bookmark reference */}
            {composer.sourceLead && (
              <div className="rounded-control border border-line bg-canvas px-3.5 py-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-ink">
                    Source post · {composer.sourceLead.authorName || composer.sourceLead.authorHandle}
                  </span>
                  <div className="flex items-center gap-3">
                    <a
                      href={composer.sourceLead.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-muted hover:text-ink hover:underline"
                    >
                      Open on X <ArrowUpRight size={11} />
                    </a>
                    <button
                      type="button"
                      onClick={() => setShowSourcePost((v) => !v)}
                      className="font-medium text-muted hover:text-ink"
                    >
                      {showSourcePost ? "Hide" : "Show"}
                    </button>
                  </div>
                </div>
                {showSourcePost && (
                  <p className="mt-1.5 max-h-28 overflow-y-auto whitespace-pre-wrap text-muted leading-relaxed">
                    {composer.sourceLead.text}
                  </p>
                )}
              </div>
            )}

            {/* Quick email switcher if tweet listed multiple contact addresses */}
            {composer.sourceLead && composer.sourceLead.emails.length > 1 && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-muted">Emails in post:</span>
                {composer.sourceLead.emails.map((email) => (
                  <button
                    key={email}
                    type="button"
                    onClick={() => patchComposer({ toEmail: email })}
                    className={cn(
                      "rounded-[6px] border px-2 py-0.5 font-mono transition-colors",
                      composer.toEmail.toLowerCase() === email
                        ? "border-ink bg-selected font-semibold text-ink"
                        : "border-line-field bg-card text-muted hover:text-ink",
                    )}
                  >
                    {email}
                  </button>
                ))}
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                label="Recipient email *"
                placeholder="founder@company.com"
                value={composer.toEmail}
                onChange={(e) => patchComposer({ toEmail: e.target.value })}
              />
              <Input
                label="Recipient name"
                placeholder="Alex"
                value={composer.toName}
                onChange={(e) => patchComposer({ toName: e.target.value })}
              />
              <Input
                label="Company"
                placeholder="Acme AI"
                value={composer.company}
                onChange={(e) => patchComposer({ company: e.target.value })}
              />
              <Input
                label="Role / Reason"
                placeholder="Founding Engineer"
                value={composer.role}
                onChange={(e) => patchComposer({ role: e.target.value })}
              />
              {accounts.length > 0 && (
                <Select
                  label="Send from Gmail"
                  value={composer.googleAccountId}
                  onChange={(e) => patchComposer({ googleAccountId: e.target.value })}
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.email} {a.isPrimary ? "(Primary)" : ""}
                    </option>
                  ))}
                </Select>
              )}
              <Select
                label="Follow-up reminder"
                value={composer.followUpDays}
                onChange={(e) => patchComposer({ followUpDays: Number(e.target.value) })}
              >
                <option value={2}>In 2 days</option>
                <option value={4}>In 4 days</option>
                <option value={7}>In 7 days</option>
                <option value={14}>In 14 days</option>
              </Select>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-label text-muted">Email copy</span>
              {aiReady && (
                <Button variant="secondary" size="sm" onClick={draftWithAi} disabled={drafting || busy}>
                  <Sparkles size={13} className="mr-1.5" />
                  {drafting ? "Drafting…" : "Draft with AI from profile"}
                </Button>
              )}
            </div>

            <Input
              label="Subject *"
              placeholder="Founding Engineer at Acme"
              value={composer.subject}
              onChange={(e) => patchComposer({ subject: e.target.value })}
            />
            <Textarea
              label="Message *"
              rows={6}
              placeholder="Write a crisp, direct note…"
              value={composer.body}
              onChange={(e) => patchComposer({ body: e.target.value })}
            />

            <div className="flex flex-col gap-2 rounded-control border border-line bg-canvas px-3.5 py-2.5">
              <Checkbox
                checked={composer.attachBaseResume}
                onChange={(e) => patchComposer({ attachBaseResume: e.target.checked })}
                label={
                  <span className="inline-flex items-center gap-1.5">
                    <Paperclip size={13} className="text-muted" aria-hidden="true" />
                    Attach my Base Resume PDF
                  </span>
                }
              />
              {composer.sourceLead && (
                <Checkbox
                  checked={composer.markBookmarkDone}
                  onChange={(e) => patchComposer({ markBookmarkDone: e.target.checked })}
                  label="Mark this X bookmark as Done after sending"
                />
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3">
              <Button variant="text" onClick={() => setComposerOpen(false)} disabled={busy}>
                Cancel
              </Button>
              <Button variant="secondary" onClick={saveDraft} disabled={busy || !composer.toEmail.trim()}>
                Save draft
              </Button>
              <Button variant="primary" onClick={sendDirect} disabled={busy || drafting || !canSendDirect}>
                <Send size={13} className="mr-1.5" />
                {busy ? "Sending…" : "Send via Gmail"}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </PageHeader>
  );
}
