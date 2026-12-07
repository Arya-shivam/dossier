"use client";

import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  EyeOff,
  Link2,
  RefreshCw,
  Search,
  ShieldAlert,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition, type ReactNode } from "react";

import { formatWhen } from "@/components/email/conversation";
import { PageContainer, PageHeader } from "@/components/page-header";
import { SyncRangePicker } from "@/components/sync-range-picker";
import { toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusDot } from "@/components/ui/status-dot";
import { cn } from "@/lib/cn";
import { checkInbox, dismissEmail, linkEmail, markHandled } from "@/lib/google/actions";
import {
  getEmailCategoryMeta,
  REPLY_KIND_BADGE,
  resolveEmailCategory,
} from "@/lib/google/email-categories";
import type { EmailView, Inbox } from "@/lib/google/inbox-data";
import type { SyncRangeInput } from "@/lib/sync-range";

type InboxTab =
  | "useful"
  | "needs_reply"
  | "job_outreach"
  | "important_personal"
  | "finance_security"
  | "spam_rescued"
  | "noise";

type SortMode = "newest" | "oldest" | "category" | "sender";

type DecoratedEmail = EmailView & {
  bucket: "waiting" | "unmatched" | "updates" | "noise";
};

function toTimestamp(date: Date | string): number {
  return date instanceof Date ? date.getTime() : Date.parse(String(date));
}

/** Categorized, filterable, sortable Inbox with unified date/range sync. */
export function InboxScreen({
  inbox,
  connected,
  configured,
  lastSync,
  problem,
  timeZone,
  applications,
  overview,
}: {
  overview?: ReactNode;
  inbox: Inbox;
  /** Reading replies is on and allowed. */
  connected: boolean;
  /** The server has a Google client. */
  configured: boolean;
  lastSync: Date | null;
  problem: string | null;
  aiReady: boolean;
  timeZone?: string;
  /** For linking a mail to a tracked job application by hand. */
  applications: { id: string; label: string }[];
}) {
  const router = useRouter();
  const [checking, startChecking] = useTransition();
  const [syncRange, setSyncRange] = useState<SyncRangeInput>({ preset: "14d" });
  const [tab, setTab] = useState<InboxTab>("useful");
  const [sortBy, setSortBy] = useState<SortMode>("newest");
  const [accountFilter, setAccountFilter] = useState<string>("all");
  const [query, setQuery] = useState("");

  const check = () =>
    startChecking(async () => {
      toastResult(await checkInbox({ range: syncRange }));
      router.refresh();
    });

  // Combine all synced incoming mail into one deduplicated list with bucket metadata
  const allEmails = useMemo<DecoratedEmail[]>(() => {
    const seen = new Set<string>();
    const merged: DecoratedEmail[] = [];
    const push = (items: EmailView[] | undefined, bucket: DecoratedEmail["bucket"]) => {
      for (const item of items ?? []) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        merged.push({ ...item, bucket });
      }
    };
    push(inbox.waiting, "waiting");
    push(inbox.unmatched, "unmatched");
    push(inbox.updates, "updates");
    push(inbox.noise, "noise");
    return merged;
  }, [inbox]);

  const usefulEmails = useMemo(
    () => allEmails.filter((email) => email.bucket !== "noise"),
    [allEmails],
  );

  const accounts = useMemo(() => {
    const set = new Set<string>();
    for (const email of allEmails) {
      if (email.accountEmail) set.add(email.accountEmail);
    }
    return Array.from(set).sort();
  }, [allEmails]);

  const counts = useMemo(() => {
    let needsReply = 0;
    let jobOutreach = 0;
    let importantPersonal = 0;
    let financeSecurity = 0;
    let spamRescued = 0;
    let noise = 0;

    for (const email of allEmails) {
      if (email.bucket === "noise") {
        noise++;
        continue;
      }
      if (email.bucket === "waiting") needsReply++;
      if (email.fromSpam) spamRescued++;
      const cat = resolveEmailCategory(email);
      if (cat === "job_reply" || cat === "cold_reply") jobOutreach++;
      if (cat === "important" || cat === "personal") importantPersonal++;
      if (cat === "finance" || cat === "security") financeSecurity++;
    }

    return {
      useful: usefulEmails.length,
      needsReply,
      jobOutreach,
      importantPersonal,
      financeSecurity,
      spamRescued,
      noise,
    };
  }, [allEmails, usefulEmails.length]);

  const tabs = useMemo(() => {
    const list: { id: InboxTab; label: string; count: number }[] = [
      { id: "useful", label: "All useful", count: counts.useful },
      { id: "needs_reply", label: "Needs reply", count: counts.needsReply },
      { id: "job_outreach", label: "Job & Outreach", count: counts.jobOutreach },
      { id: "important_personal", label: "Important & Personal", count: counts.importantPersonal },
      { id: "finance_security", label: "Finance & Security", count: counts.financeSecurity },
    ];
    if (counts.spamRescued > 0) {
      list.push({ id: "spam_rescued", label: "Spam rescued", count: counts.spamRescued });
    }
    if (counts.noise > 0) {
      list.push({ id: "noise", label: "Filtered noise", count: counts.noise });
    }
    return list;
  }, [counts]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = allEmails.filter((email) => {
      if (tab === "noise") {
        if (email.bucket !== "noise") return false;
      } else {
        if (email.bucket === "noise") return false;
        const cat = resolveEmailCategory(email);
        if (tab === "needs_reply" && email.bucket !== "waiting") return false;
        if (tab === "job_outreach" && cat !== "job_reply" && cat !== "cold_reply") return false;
        if (tab === "important_personal" && cat !== "important" && cat !== "personal") return false;
        if (tab === "finance_security" && cat !== "finance" && cat !== "security") return false;
        if (tab === "spam_rescued" && !email.fromSpam) return false;
      }

      if (accountFilter !== "all" && email.accountEmail !== accountFilter) return false;

      if (!q) return true;
      const catMeta = getEmailCategoryMeta(email);
      return (
        email.fromName.toLowerCase().includes(q) ||
        email.fromAddress.toLowerCase().includes(q) ||
        email.subject.toLowerCase().includes(q) ||
        email.summary.toLowerCase().includes(q) ||
        email.body.toLowerCase().includes(q) ||
        catMeta.label.toLowerCase().includes(q) ||
        (email.application?.company.toLowerCase().includes(q) ?? false) ||
        (email.application?.role.toLowerCase().includes(q) ?? false)
      );
    });

    const sorted = [...filtered];
    sorted.sort((a, b) => {
      if (sortBy === "oldest") return toTimestamp(a.sentAt) - toTimestamp(b.sentAt);
      if (sortBy === "sender") {
        const nameA = (a.fromName || a.fromAddress).toLowerCase();
        const nameB = (b.fromName || b.fromAddress).toLowerCase();
        return nameA.localeCompare(nameB) || toTimestamp(b.sentAt) - toTimestamp(a.sentAt);
      }
      if (sortBy === "category") {
        const orderDiff = getEmailCategoryMeta(a).sortOrder - getEmailCategoryMeta(b).sortOrder;
        return orderDiff !== 0 ? orderDiff : toTimestamp(b.sentAt) - toTimestamp(a.sentAt);
      }
      // Default: newest first
      return toTimestamp(b.sentAt) - toTimestamp(a.sentAt);
    });

    return sorted;
  }, [allEmails, tab, accountFilter, query, sortBy]);

  const emptyAll = allEmails.length === 0;

  return (
    <PageHeader
      title="Inbox"
      description={
        connected
          ? `${counts.needsReply} need a reply · ${counts.useful} useful ${counts.useful === 1 ? "email" : "emails"}`
          : "Connect Gmail to see your email here."
      }
      actions={
        connected ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className={cn("text-meta", problem ? "text-error" : "text-muted")}>
              {problem ?? (lastSync ? `Checked ${formatWhen(lastSync, timeZone)}` : "Not checked yet")}
            </span>
            <SyncRangePicker
              value={syncRange}
              onChange={setSyncRange}
              disabled={checking}
              ariaLabel="Inbox sync range"
            />
            <Button variant="secondary" onClick={check} disabled={checking}>
              <RefreshCw size={13} className={cn("mr-1.5", checking && "animate-spin")} />
              {checking ? "Checking…" : "Check now"}
            </Button>
          </div>
        ) : (
          <Link href="/settings?section=google" className={buttonClassName("primary", "md", "hover:text-on-primary")}>
            {configured ? "Connect Gmail" : "Set up Google"}
          </Link>
        )
      }
    >
      {overview}

      <PageContainer>
        {emptyAll ? (
          <div className="rounded-panel border border-line-card bg-card px-7 py-6 text-sm text-muted">
            {connected
              ? "Nothing synced yet. Pick a date range above and click Check now to pull recent Gmail threads."
              : "Nothing here yet."}
          </div>
        ) : (
          <>
            {/* Category filter tabs + search + sort + account filter */}
            <div className="flex flex-col gap-3">
              <div
                role="tablist"
                aria-label="Filter emails by category"
                className="flex flex-wrap items-center gap-1.5"
              >
                {tabs.map((item) => {
                  const active = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setTab(item.id)}
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                        active
                          ? "border-ink bg-ink text-on-primary"
                          : "border-line bg-card text-muted hover:bg-hover hover:text-ink",
                      )}
                    >
                      <span>{item.label}</span>
                      <span
                        className={cn(
                          "tabular-nums text-[11px]",
                          active ? "text-on-primary/80" : "text-muted",
                        )}
                      >
                        {item.count}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[220px] flex-1">
                  <Search
                    size={14}
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted"
                  />
                  <Input
                    aria-label="Search inbox"
                    placeholder="Search sender, subject, summary, or category…"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    className="pl-8"
                  />
                </div>

                {accounts.length > 1 && (
                  <select
                    aria-label="Filter by Gmail account"
                    value={accountFilter}
                    onChange={(event) => setAccountFilter(event.target.value)}
                    className="h-[36px] cursor-pointer rounded-control border border-line-input bg-input px-2.5 text-control text-ink"
                  >
                    <option value="all">All Gmail accounts ({accounts.length})</option>
                    {accounts.map((acct) => (
                      <option key={acct} value={acct}>
                        {acct}
                      </option>
                    ))}
                  </select>
                )}

                <select
                  aria-label="Sort emails"
                  value={sortBy}
                  onChange={(event) => setSortBy(event.target.value as SortMode)}
                  className="h-[36px] cursor-pointer rounded-control border border-line-input bg-input px-2.5 text-control text-ink"
                >
                  <option value="newest">Sort: Newest first</option>
                  <option value="oldest">Sort: Oldest first</option>
                  <option value="category">Sort: Category</option>
                  <option value="sender">Sort: Sender (A–Z)</option>
                </select>
              </div>
            </div>

            {/* Email list */}
            <section
              aria-label="Emails"
              className="flex flex-col overflow-hidden rounded-panel border border-line-card bg-card"
            >
              <div className="flex items-center justify-between border-b border-line px-6 py-3">
                <span className="text-meta font-medium text-muted">
                  Showing <strong className="text-ink tabular-nums">{visible.length}</strong>{" "}
                  {visible.length === 1 ? "email" : "emails"}
                  {tab === "noise" ? " (auto-filtered as promotional / low-priority noise)" : ""}
                </span>
                {(query || accountFilter !== "all" || tab !== "useful") && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery("");
                      setAccountFilter("all");
                      setTab("useful");
                    }}
                    className="cursor-pointer text-xs font-medium text-muted hover:text-ink"
                  >
                    Reset filters
                  </button>
                )}
              </div>

              {visible.length === 0 ? (
                <p className="px-6 py-8 text-sm text-muted">
                  No emails match this filter. Try another category tab or widen your sync date range above.
                </p>
              ) : (
                <ul className="divide-y divide-line">
                  {visible.map((email) => (
                    <EmailCard
                      key={email.id}
                      email={email}
                      timeZone={timeZone}
                      showAccountBadge={accounts.length > 1}
                      applications={applications}
                    />
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </PageContainer>
    </PageHeader>
  );
}

function EmailCard({
  email,
  timeZone,
  showAccountBadge,
  applications,
}: {
  email: DecoratedEmail;
  timeZone?: string;
  showAccountBadge: boolean;
  applications: { id: string; label: string }[];
}) {
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const [linkingOpen, setLinkingOpen] = useState(false);
  const [choice, setChoice] = useState("");
  const [pending, startTransition] = useTransition();

  const category = getEmailCategoryMeta(email);
  const kindBadge = email.kind && email.kind !== "OTHER" ? REPLY_KIND_BADGE[email.kind] : null;
  const application = email.application;

  const run = (work: () => Promise<{ ok: boolean }>) =>
    startTransition(async () => {
      if ((await work()).ok) {
        setLinkingOpen(false);
        setChoice("");
        router.refresh();
      }
    });

  const senderDisplay = email.fromName || email.fromAddress || "Unknown sender";
  const showFromEmail = Boolean(email.fromName && email.fromAddress && email.fromName !== email.fromAddress);

  return (
    <li className={cn("flex flex-col gap-2.5 px-6 py-4 transition-colors", email.handled && "bg-hover/30")}>
      {/* Top row: Sender + Category Tags + Timestamp */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          {application && <StatusDot status={application.status} />}
          <span className="text-field font-semibold text-ink">{senderDisplay}</span>
          {showFromEmail && (
            <span className="truncate text-meta text-muted">&lt;{email.fromAddress}&gt;</span>
          )}

          {/* Category tag */}
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium",
              category.badgeClass,
            )}
          >
            <span className={cn("size-1.5 rounded-full", category.dotClass)} aria-hidden="true" />
            {category.label}
          </span>

          {/* Reply kind tag (Interview, Offer, Question, etc.) */}
          {kindBadge && (
            <span
              className={cn(
                "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px]",
                kindBadge.className,
              )}
            >
              {kindBadge.label}
            </span>
          )}

          {/* Spam rescue badge */}
          {email.fromSpam && (
            <span className="inline-flex items-center gap-1 rounded-full border border-warning/30 bg-warning-surface px-2 py-0.5 text-[11px] font-medium text-warning">
              <ShieldAlert size={11} aria-hidden="true" />
              Rescued from Spam
            </span>
          )}

          {/* Needs reply badge */}
          {email.bucket === "waiting" && (
            <span className="inline-flex items-center rounded-full border border-ink/20 bg-ink px-2 py-0.5 text-[11px] font-medium text-on-primary">
              Needs reply
            </span>
          )}

          {/* Linked application badge */}
          {application && (
            <Link
              href={`/applications/${application.id}?tab=conversation`}
              className="inline-flex items-center gap-1 rounded-full border border-line bg-hover px-2 py-0.5 text-[11px] font-medium text-ink hover:underline"
            >
              {[application.company, application.role].filter(Boolean).join(" · ")}
              <ArrowUpRight size={10} aria-hidden="true" />
            </Link>
          )}

          {/* Gmail account badge when multi-account */}
          {showAccountBadge && email.accountEmail && (
            <span className="rounded-full border border-line px-2 py-0.5 text-[11px] text-muted">
              {email.accountEmail}
            </span>
          )}
        </div>

        <span className="shrink-0 text-meta text-muted tabular-nums">
          {formatWhen(email.sentAt, timeZone)}
        </span>
      </div>

      {/* Subject & AI Summary */}
      <div className="flex flex-col gap-0.5">
        {email.subject && (
          <p className="text-sm font-medium text-ink">{email.subject}</p>
        )}
        <p className="text-meta leading-relaxed text-muted">
          {email.summary || email.body.slice(0, 180) || "No preview text."}
        </p>
      </div>

      {/* Expanded full email body */}
      {expanded && (
        <div className="rounded-control border border-line bg-hover/40 px-4 py-3 text-xs leading-relaxed whitespace-pre-wrap text-ink">
          {email.body.trim() || "(Empty email body)"}
        </div>
      )}

      {/* Quiet action bar */}
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {application && (
          <Link
            href={`/applications/${application.id}?tab=conversation`}
            className={buttonClassName("secondary", "sm")}
          >
            Open conversation
            <ArrowUpRight size={12} className="ml-1" aria-hidden="true" />
          </Link>
        )}

        {email.body.trim() && (
          <Button
            size="sm"
            variant="text"
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? (
              <>
                <ChevronUp size={13} className="mr-1" aria-hidden="true" />
                Hide email
              </>
            ) : (
              <>
                <ChevronDown size={13} className="mr-1" aria-hidden="true" />
                Show email
              </>
            )}
          </Button>
        )}

        {!application && applications.length > 0 && (
          <Button
            size="sm"
            variant="text"
            disabled={pending}
            onClick={() => setLinkingOpen((prev) => !prev)}
          >
            <Link2 size={13} className="mr-1" aria-hidden="true" />
            {linkingOpen ? "Cancel link" : "Link to app"}
          </Button>
        )}

        <Button
          size="sm"
          variant="text"
          disabled={pending}
          onClick={() =>
            run(async () =>
              toastResult(await markHandled({ emailId: email.id, handled: !email.handled })),
            )
          }
        >
          <Check size={13} className="mr-1" aria-hidden="true" />
          {email.handled ? "Mark unread" : "Mark done"}
        </Button>

        {!application && (
          <Button
            size="sm"
            variant="text"
            className="ml-auto text-muted hover:text-ink"
            disabled={pending}
            onClick={() =>
              run(async () => toastResult(await dismissEmail({ emailId: email.id })))
            }
          >
            <EyeOff size={13} className="mr-1" aria-hidden="true" />
            Hide
          </Button>
        )}
      </div>

      {/* Collapsible Application Linker (only shown when user clicks "Link to app") */}
      {linkingOpen && !application && applications.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-control border border-line bg-hover/40 p-3">
          <p className="text-xs text-muted">
            Attach this email thread to a tracked job application so future replies appear on its Conversation tab.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Link to application"
              value={choice}
              onChange={(event) => setChoice(event.target.value)}
              className="h-[30px] max-w-[340px] min-w-[200px] flex-1 cursor-pointer rounded-control border border-line-input bg-input px-2 text-control"
            >
              <option value="">Choose application…</option>
              {applications.map((app) => (
                <option key={app.id} value={app.id}>
                  {app.label}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              variant="secondary"
              disabled={!choice || pending}
              onClick={() =>
                run(async () =>
                  toastResult(await linkEmail({ emailId: email.id, applicationId: choice })),
                )
              }
            >
              Link
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}
