import "server-only";

import { z } from "zod";

import { ApplicationStatus, ColdEmailStatus, DigestKind, DocumentKind, EmailDirection } from "@/generated/prisma/enums";
import { getAiProvider } from "@/lib/ai";
import { isAiConfigured } from "@/lib/ai/config";
import { jevClassifyEmail, loadJevConfig, mapConcurrent } from "@/lib/ai/jev";
import { loadTaskOptions } from "@/lib/ai/task-options";
import { classifyReply } from "@/lib/ai/tasks";
import { unitsSchema } from "@/lib/application-data";
import { emailParts } from "@/lib/application-email";
import { dayOf } from "@/lib/calendar-view";
import { logServerError } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import { loadSettings } from "@/lib/settings-data";
import { lastKnownTimeZone } from "@/lib/time-zone";

import { googleConnection, loadGoogleAccounts } from "./account";
import { pullInterviewEvents } from "./availability";
import { GoogleError } from "./errors";
import { currentHistoryId, getMessage, messagesSince, searchMessages, type ReadMail } from "./gmail";
import { matchMail, worthSuggesting, type MatchableApplication } from "./matching";
import { hasScopes } from "./oauth";
import { parseAddress, stripQuoted } from "./mime";

// The inbox check (E15-3 + multi-account + spam rescue + useful email digest):
// polls every connected Gmail account, rescues job/cold replies from SPAM,
// links threads to applications and cold emails, classifies usefulness with AI,
// and keeps today's EMAIL DailyDigest fresh.

/** Mail is kept up to this length. */
const MAX_BODY = 20_000;
/** The first check looks this far back. */
const FIRST_LOOK = "newer_than:21d";
/** Gmail's tabs for mail that's never useful. */
const NOISE_LABELS = ["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_FORUMS", "TRASH", "CHAT"];
/** Keywords used to decide whether a SPAM email is worth rescuing for job/outreach review. */
const SPAM_RESCUE_PATTERN =
  /\b(interview|application|applied|candidate|recruiter|hiring|position|role|offer|assessment|coding challenge|take-home|shortlist|screening|unfortunately|moving forward|next steps|schedule a call|follow[- ]?up)\b/i;

export const questionsSchema = z.array(z.string());

async function matchables(): Promise<MatchableApplication[]> {
  // Agent drafts waiting for review were never sent: no reply can be about them (#195).
  const applications = await prisma.application.findMany({
    where: { archivedAt: null, awaitingReview: false },
    select: {
      id: true,
      company: true,
      status: true,
      postingText: true,
      updatedAt: true,
      documents: { where: { kind: DocumentKind.EMAIL }, select: { units: true } },
    },
  });
  return applications.map(({ documents, ...application }) => {
    const units = unitsSchema.safeParse(documents[0]?.units);
    return { ...application, emailTo: units.success ? emailParts(units.data).to : "" };
  });
}

async function knownThreads(): Promise<Map<string, string>> {
  const [linked, sent] = await Promise.all([
    prisma.emailMessage.findMany({ where: { applicationId: { not: null } }, select: { threadId: true, applicationId: true }, distinct: ["threadId"] }),
    prisma.application.findMany({ where: { emailThreadId: { not: null } }, select: { id: true, emailThreadId: true } }),
  ]);
  return new Map([
    ...linked.map((entry) => [entry.threadId, entry.applicationId!] as const),
    ...sent.map((entry) => [entry.emailThreadId!, entry.id] as const),
  ]);
}

async function knownColdEmails(): Promise<{ byThread: Map<string, string>; byRecipient: Map<string, string> }> {
  const rows = await prisma.coldEmail.findMany({
    where: { status: { in: [ColdEmailStatus.SENT, ColdEmailStatus.REPLIED] } },
    orderBy: { sentAt: "desc" },
    select: { id: true, threadId: true, toEmail: true },
  });
  const byThread = new Map<string, string>();
  const byRecipient = new Map<string, string>();
  for (const row of rows) {
    if (row.threadId && !byThread.has(row.threadId)) byThread.set(row.threadId, row.id);
    const addr = row.toEmail.trim().toLowerCase();
    if (addr && !byRecipient.has(addr)) byRecipient.set(addr, row.id);
  }
  return { byThread, byRecipient };
}

export type SyncResult = { fetched: number; kept: number; read: number; rescuedFromSpam: number };

/**
 * Syncs all connected Gmail accounts that have the `read` scope.
 * Failures are recorded per-account so Settings can display them without
 * blocking other connected accounts.
 */
export async function syncInbox({ signal }: { signal?: AbortSignal } = {}): Promise<SyncResult> {
  const [accounts, settings] = await Promise.all([loadGoogleAccounts(), loadSettings()]);
  if (accounts.length === 0) throw new GoogleError("not-connected", "Connect your Google account in Settings → Google first.");

  const readable = accounts.filter((account) => hasScopes(account.scopes, "read"));
  if (readable.length === 0) throw new GoogleError("scope", "Dossier doesn't have permission to read Gmail yet. Allow it in Settings → Google.");

  const totals: SyncResult = { fetched: 0, kept: 0, read: 0, rescuedFromSpam: 0 };
  let firstError: unknown = null;

  for (const account of readable) {
    if (signal?.aborted) break;
    try {
      const result = await runSyncForAccount({
        accountId: account.id,
        historyId: account.historyId,
        ownAddress: account.email,
        scope: settings.gmailScope,
        checkSpam: settings.gmailCheckSpam,
        signal,
      });
      await prisma.googleAccount.update({
        where: { id: account.id },
        data: { lastSyncAt: new Date(), syncProblem: null, historyId: result.historyId },
      });
      totals.fetched += result.counts.fetched;
      totals.kept += result.counts.kept;
      totals.read += result.counts.read;
      totals.rescuedFromSpam += result.counts.rescuedFromSpam;
    } catch (error) {
      logServerError(
        `inbox check (${account.email})`,
        error instanceof GoogleError && error.detail ? new GoogleError(error.problem, `${error.message} (${error.detail})`) : error,
      );
      const message = error instanceof GoogleError ? error.message : "The inbox check failed. It tries again on its own.";
      await prisma.googleAccount.updateMany({ where: { id: account.id }, data: { syncProblem: message } }).catch(() => {});
      firstError ??= error;
    }
  }

  // Refresh today's EMAIL digest after sync so the dashboard stays current.
  await refreshEmailDigest().catch((error) => logServerError("email digest", error));

  if (firstError && readable.length === 1) throw firstError;
  return totals;
}

async function runSyncForAccount({
  accountId,
  historyId,
  ownAddress,
  scope,
  checkSpam,
  signal,
}: {
  accountId: string;
  historyId: string | null;
  ownAddress: string;
  scope: "known" | "all";
  checkSpam: boolean;
  signal?: AbortSignal;
}) {
  let ids: string[];
  let next: string;
  const since = historyId ? await messagesSince(historyId, signal, accountId) : null;
  if (since) {
    ids = since.ids;
    next = since.historyId;
  } else {
    // First check, or Gmail forgot where the last one was: look back a few weeks.
    next = await currentHistoryId(signal, accountId);
    ids = await searchMessages(`${FIRST_LOOK} -in:chats -category:promotions -category:social`, { max: 200, signal, accountId });
  }

  // Targeted SPAM rescue pass: pull recent spam message IDs so recruiter/cold replies aren't missed.
  const spamIds = checkSpam
    ? await searchMessages("in:spam newer_than:7d", { max: 30, signal, accountId, includeSpamTrash: true }).catch(() => [])
    : [];

  const allCandidateIds = [...new Set([...ids, ...spamIds])];
  const seen = new Set(
    (await prisma.emailMessage.findMany({ where: { gmailId: { in: allCandidateIds } }, select: { gmailId: true } })).map((entry) => entry.gmailId),
  );
  const fresh = allCandidateIds.filter((id) => !seen.has(id));
  const counts: SyncResult = { fetched: fresh.length, kept: 0, read: 0, rescuedFromSpam: 0 };
  if (fresh.length === 0) return { historyId: next, counts };

  const [applications, threads, coldEmails, aiReady, jevConfig] = await Promise.all([
    matchables(),
    knownThreads(),
    knownColdEmails(),
    isAiConfigured(),
    loadJevConfig(),
  ]);
  const kept: {
    id: string;
    from: string;
    subject: string;
    body: string;
    isSpam: boolean;
    linkedToApplication: boolean;
    linkedToColdEmail: boolean;
  }[] = [];
  const mails: ReadMail[] = [];
  for (const id of fresh) {
    const mail = await getMessage(id, signal, accountId);
    if (mail) mails.push(mail);
  }
  mails.sort((a, b) => a.date.getTime() - b.date.getTime());

  for (const mail of mails) {
    const from = parseAddress(mail.from);
    const outgoing = mail.labels.includes("SENT") || from.address === ownAddress.toLowerCase();
    const isSpam = mail.labels.includes("SPAM");
    if (mail.labels.some((label) => NOISE_LABELS.includes(label))) continue;

    const match = matchMail({ threadId: mail.threadId, fromName: from.name, fromAddress: from.address, subject: mail.subject }, applications, threads);
    const coldEmailId = !outgoing
      ? (coldEmails.byThread.get(mail.threadId) ?? coldEmails.byRecipient.get(from.address.toLowerCase()) ?? null)
      : (coldEmails.byThread.get(mail.threadId) ?? null);

    if (isSpam) {
      // Only rescue spam if it matches a known application/cold email OR looks hiring/recruiter-related.
      const looksRelevant = Boolean(match || coldEmailId || SPAM_RESCUE_PATTERN.test(`${mail.subject}\n${mail.text.slice(0, 1200)}`));
      if (outgoing || !looksRelevant) continue;
    } else {
      // Your own mail only counts in a thread Dossier knows; other mail follows the scope setting.
      if (!match && !coldEmailId && (outgoing || scope === "known" || !mail.labels.includes("INBOX"))) continue;
      if (outgoing && match?.by !== "thread" && !coldEmailId) continue;
    }

    const body = stripQuoted(mail.text).slice(0, MAX_BODY);
    const created = await prisma.emailMessage.upsert({
      where: { gmailId: mail.id },
      create: {
        gmailId: mail.id,
        threadId: mail.threadId,
        googleAccountId: accountId,
        applicationId: match?.applicationId ?? null,
        coldEmailId,
        direction: outgoing ? EmailDirection.OUTGOING : EmailDirection.INCOMING,
        fromName: from.name,
        fromAddress: from.address,
        toAddress: mail.to,
        subject: mail.subject,
        messageId: mail.messageId,
        body,
        sentAt: mail.date,
        fromSpam: isSpam,
        // Your own messages need no answer.
        handledAt: outgoing ? mail.date : null,
      },
      update: {},
    });

    if (match) threads.set(mail.threadId, match.applicationId);
    if (coldEmailId && !outgoing) {
      await prisma.coldEmail
        .updateMany({
          where: { id: coldEmailId, status: ColdEmailStatus.SENT },
          data: { status: ColdEmailStatus.REPLIED, repliedAt: mail.date },
        })
        .catch(() => {});
    }
    counts.kept++;
    if (isSpam) counts.rescuedFromSpam++;
    if (!outgoing) {
      kept.push({
        id: created.id,
        from: [from.name, `<${from.address}>`].filter(Boolean).join(" "),
        subject: mail.subject,
        body,
        isSpam,
        linkedToApplication: Boolean(match?.applicationId),
        linkedToColdEmail: Boolean(coldEmailId),
      });
    }
  }

  // System 1 triage via Jev: filter out clutter/noise in ~100ms before calling System 2 LLM.
  let deepReadIds = kept.map((item) => item.id);
  if (jevConfig.apiKey && kept.length > 0) {
    const triaged = await mapConcurrent(kept, 6, async (item) => {
      if (signal?.aborted) return { id: item.id, needsDeepRead: true, triagedByJev: false };
      try {
        const verdict = await jevClassifyEmail(item, { apiKey: jevConfig.apiKey!, model: jevConfig.model, signal });
        const autoHandle = !verdict.useful && !item.linkedToApplication && !item.linkedToColdEmail;
        await prisma.emailMessage.update({
          where: { id: item.id },
          data: {
            useful: verdict.useful,
            category: verdict.category,
            classifiedWith: `jev:${verdict.model}`,
            ...(autoHandle ? { handledAt: new Date() } : {}),
          },
        });
        return { id: item.id, needsDeepRead: verdict.needsDeepRead, triagedByJev: true };
      } catch (error) {
        logServerError("jev email triage", error);
        return { id: item.id, needsDeepRead: true, triagedByJev: false };
      }
    });
    counts.read += triaged.filter((t) => t.triagedByJev && !t.needsDeepRead).length;
    deepReadIds = triaged.filter((t) => t.needsDeepRead).map((t) => t.id);
  }

  if (aiReady) {
    for (const id of deepReadIds) {
      if (signal?.aborted) break;
      try {
        await readReply(id, signal);
        counts.read++;
      } catch (error) {
        // Left unread; "Read again" in the inbox tries once more.
        logServerError("reading a reply", error);
      }
    }
  }
  return { historyId: next, counts };
}

/** Has the AI read a kept mail: what it is, whether it's useful vs noise, what it asks, and suggested status. */
export async function readReply(emailId: string, signal?: AbortSignal): Promise<void> {
  const email = await prisma.emailMessage.findUniqueOrThrow({
    where: { id: emailId },
    include: {
      application: { select: { company: true, role: true, status: true } },
      coldEmail: { select: { company: true, role: true } },
    },
  });
  const [provider, options, settings] = await Promise.all([getAiProvider(), loadTaskOptions(), loadSettings()]);
  const contextLabel = email.application
    ? [email.application.role, email.application.company].filter(Boolean).join(" at ")
    : email.coldEmail
      ? `Cold outreach to ${[email.coldEmail.role, email.coldEmail.company].filter(Boolean).join(" at ")}`
      : null;

  const { data, promptVersion } = await classifyReply(
    provider,
    {
      from: [email.fromName, `<${email.fromAddress}>`].filter(Boolean).join(" "),
      subject: email.subject,
      body: email.body,
      sentAt: email.sentAt,
      timeZone: settings.workTimeZone ?? (await lastKnownTimeZone()),
      application: contextLabel,
    },
    { ...options, signal },
  );
  const current = email.application?.status ?? ApplicationStatus.SENT;
  const autoHandle =
    data.kind === "ACKNOWLEDGEMENT" ||
    data.kind === "REJECTION" ||
    (!data.useful && !email.applicationId && !email.coldEmailId);

  await prisma.emailMessage.update({
    where: { id: emailId },
    data: {
      kind: data.kind,
      summary: data.summary,
      questions: data.questions,
      useful: data.useful,
      category: email.coldEmailId ? "cold_reply" : data.category,
      suggestedStatus: email.application && worthSuggesting(current, data.suggestedStatus) ? data.suggestedStatus : null,
      confirmedAt: data.confirmedAt,
      classifiedWith: promptVersion,
      ...(autoHandle ? { handledAt: new Date() } : {}),
    },
  });
}

/** Builds/updates today's EMAIL DailyDigest from the last 24h of useful incoming mail. */
export async function refreshEmailDigest(): Promise<void> {
  const timeZone = await lastKnownTimeZone();
  const today = dayOf(new Date(), timeZone);
  const since = new Date(Date.now() - 36 * 60 * 60 * 1000);

  const recent = await prisma.emailMessage.findMany({
    where: {
      direction: EmailDirection.INCOMING,
      dismissedAt: null,
      sentAt: { gte: since },
      OR: [{ useful: true }, { useful: null }, { applicationId: { not: null } }, { coldEmailId: { not: null } }, { fromSpam: true }],
    },
    orderBy: { sentAt: "desc" },
    take: 25,
    include: {
      googleAccount: { select: { email: true } },
      application: { select: { id: true, company: true, role: true } },
    },
  });

  const useful = recent.filter((m) => m.useful !== false || m.applicationId !== null || m.coldEmailId !== null || m.fromSpam);
  const spamRescued = useful.filter((m) => m.fromSpam).length;
  const jobReplies = useful.filter((m) => m.applicationId !== null || m.category === "job_reply").length;
  const coldReplies = useful.filter((m) => m.coldEmailId !== null || m.category === "cold_reply").length;

  const bullets = useful.slice(0, 10).map((m) => ({
    id: m.id,
    from: m.fromName || m.fromAddress,
    subject: m.subject,
    summary: m.summary || m.subject,
    category: m.category ?? (m.applicationId ? "job_reply" : m.coldEmailId ? "cold_reply" : "important"),
    fromSpam: m.fromSpam,
    accountEmail: m.googleAccount?.email ?? null,
    applicationId: m.applicationId,
    sentAt: m.sentAt.toISOString(),
  }));

  const summaryParts: string[] = [];
  if (useful.length === 0) {
    summaryParts.push("No useful new emails in the last 24 hours.");
  } else {
    summaryParts.push(`${useful.length} useful ${useful.length === 1 ? "email" : "emails"} across your inboxes.`);
    if (jobReplies > 0) summaryParts.push(`${jobReplies} job ${jobReplies === 1 ? "update" : "updates"}`);
    if (coldReplies > 0) summaryParts.push(`${coldReplies} cold outreach ${coldReplies === 1 ? "reply" : "replies"}`);
    if (spamRescued > 0) summaryParts.push(`${spamRescued} rescued from Spam`);
  }

  await prisma.dailyDigest.upsert({
    where: { day_kind: { day: today, kind: DigestKind.EMAIL } },
    create: {
      day: today,
      kind: DigestKind.EMAIL,
      summary: summaryParts.join(" · "),
      bullets,
      meta: { total: useful.length, jobReplies, coldReplies, spamRescued },
      generatedAt: new Date(),
    },
    update: {
      summary: summaryParts.join(" · "),
      bullets,
      meta: { total: useful.length, jobReplies, coldReplies, spamRescued },
      generatedAt: new Date(),
    },
  });
}

const globalForSync = globalThis as unknown as { inboxTimer?: ReturnType<typeof setTimeout>; inboxRunning?: boolean };

/** One scheduled check: interviews changed in Google Calendar, then new mail across all accounts. */
async function scheduledCheck(): Promise<void> {
  if (globalForSync.inboxRunning) return;
  const [connection, settings] = await Promise.all([googleConnection(), loadSettings()]);
  if (connection.status !== "connected") return;
  globalForSync.inboxRunning = true;
  try {
    // Interviews moved or deleted in Google Calendar, whether or not mail is read.
    await pullInterviewEvents().catch((error) => logServerError("calendar check", error));
    if (connection.canRead && settings.gmailRead) await syncInbox();
  } finally {
    globalForSync.inboxRunning = false;
  }
}

/** Runs a check now unless one is running; for "Check now". */
export async function checkInboxNow(): Promise<SyncResult | null> {
  if (globalForSync.inboxRunning) return null;
  globalForSync.inboxRunning = true;
  try {
    return await syncInbox();
  } finally {
    globalForSync.inboxRunning = false;
  }
}

/** Starts the frequent inbox polling timer (default every 10 minutes), once per process. */
export function startInboxSchedule(): void {
  if (globalForSync.inboxTimer) return;
  const schedule = async () => {
    const minutes = (await loadSettings().catch(() => null))?.gmailInterval ?? 10;
    globalForSync.inboxTimer = setTimeout(() => {
      void scheduledCheck()
        .catch(() => {})
        .finally(() => void schedule());
    }, minutes * 60_000);
    globalForSync.inboxTimer.unref?.();
  };
  void schedule();
}
