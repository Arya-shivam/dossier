"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { PageHeader } from "@/components/page-header";
import { toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ColdEmailStatus } from "@/generated/prisma/enums";
import {
  createColdEmailAction,
  deleteColdEmailAction,
  draftColdEmailAiAction,
  sendColdEmailAction,
  updateColdEmailAction,
} from "@/lib/daily-briefing/actions";
import { checkInbox } from "@/lib/google/actions";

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

const STATUS_BADGE: Record<ColdEmailStatus, string> = {
  DRAFT: "bg-selected text-ink",
  SENT: "bg-blue-500/15 text-blue-600 dark:text-blue-300",
  REPLIED: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  ARCHIVED: "bg-line text-muted",
};

export function OutreachScreen({
  records,
  accounts,
  aiReady,
  prefill,
}: {
  records: ColdEmailView[];
  accounts: { id: string; email: string; isPrimary: boolean }[];
  aiReady: boolean;
  prefill: { toEmail: string; company: string; role: string; context: string };
}) {
  const router = useRouter();
  const [busy, startBusy] = useTransition();
  const [googleAccountId, setGoogleAccountId] = useState(accounts[0]?.id ?? "");
  const [toName, setToName] = useState("");
  const [toEmail, setToEmail] = useState(prefill.toEmail);
  const [company, setCompany] = useState(prefill.company);
  const [role, setRole] = useState(prefill.role);
  const [context, setContext] = useState(prefill.context);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [followUpDays, setFollowUpDays] = useState(4);

  const draftWithAi = () =>
    startBusy(async () => {
      const res = await draftColdEmailAiAction({ toName, company, role, context });
      const checked = toastResult(res);
      if (checked.ok && checked.data) {
        setSubject(checked.data.subject);
        setBody(checked.data.body);
      }
    });

  const saveDraft = () =>
    startBusy(async () => {
      const res = await createColdEmailAction({
        ...(googleAccountId ? { googleAccountId } : {}),
        toName,
        toEmail,
        company,
        role,
        subject,
        body,
        notes: context,
        followUpDays,
      });
      if (toastResult(res).ok) {
        setToName("");
        setToEmail("");
        setCompany("");
        setRole("");
        setContext("");
        setSubject("");
        setBody("");
        router.refresh();
      }
    });

  const sendNow = (id: string) =>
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
      toastResult(await checkInbox({}));
      router.refresh();
    });

  return (
    <>
      <PageHeader
        title="Cold email"
        description="Draft and send crisp cold outreach from any connected Gmail account. Replies (even in Spam) are detected automatically."
        actions={
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={checkReplies} disabled={busy || accounts.length === 0}>
              {busy ? "Checking…" : "Check replies"}
            </Button>
            {accounts.length === 0 && (
              <Link href="/settings?section=google" className={buttonClassName("primary", "md", "hover:text-on-primary")}>
                Connect Gmail
              </Link>
            )}
          </div>
        }
      />

      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-6 px-6 pb-16 sm:px-8 lg:px-10">
        {/* Composer */}
        <Card className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-serif text-section">New cold email</h2>
            {aiReady && (
              <Button variant="secondary" size="sm" onClick={draftWithAi} disabled={busy}>
                {busy ? "Drafting…" : "Draft with AI from profile"}
              </Button>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Input label="Recipient email *" placeholder="founder@company.com" value={toEmail} onChange={(e) => setToEmail(e.target.value)} />
            <Input label="Recipient name" placeholder="Alex" value={toName} onChange={(e) => setToName(e.target.value)} />
            <Input label="Company" placeholder="Acme AI" value={company} onChange={(e) => setCompany(e.target.value)} />
            <Input label="Role / Reason" placeholder="Backend Engineer (Go)" value={role} onChange={(e) => setRole(e.target.value)} />
            {accounts.length > 0 && (
              <Select label="Send from Gmail" value={googleAccountId} onChange={(e) => setGoogleAccountId(e.target.value)}>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.email} {a.isPrimary ? "(Primary)" : ""}
                  </option>
                ))}
              </Select>
            )}
            <Select label="Follow-up reminder" value={followUpDays} onChange={(e) => setFollowUpDays(Number(e.target.value))}>
              <option value={2}>In 2 days</option>
              <option value={4}>In 4 days</option>
              <option value={7}>In 7 days</option>
              <option value={14}>In 14 days</option>
            </Select>
          </div>

          <Input
            label="Context for AI / notes (optional)"
            placeholder="e.g., Saw their X hiring post about Go networking infra"
            value={context}
            onChange={(e) => setContext(e.target.value)}
          />
          <Input label="Subject" placeholder="Quick question about Go backend work at Acme" value={subject} onChange={(e) => setSubject(e.target.value)} />
          <Textarea label="Message" rows={5} placeholder="Write a short, direct note…" value={body} onChange={(e) => setBody(e.target.value)} />

          <div className="flex items-center gap-2">
            <Button variant="primary" onClick={saveDraft} disabled={busy || !toEmail.trim()}>
              Save draft
            </Button>
          </div>
        </Card>

        {/* List */}
        <Card className="flex flex-col gap-3">
          <div className="flex items-baseline justify-between">
            <h2 className="text-[15px] font-medium">Outreach tracker ({records.length})</h2>
          </div>

          {records.length === 0 ? (
            <p className="py-4 text-sm text-muted">No cold emails yet. Save a draft above to send from your connected Gmail.</p>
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
                        {followUpDue && (
                          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                            Follow-up due
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {item.status === ColdEmailStatus.DRAFT && accounts.length > 0 && (
                          <Button variant="primary" size="sm" onClick={() => sendNow(item.id)} disabled={busy}>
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
      </div>
    </>
  );
}
