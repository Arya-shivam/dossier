"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { BookmarkStatus, ColdEmailStatus, WorkArea } from "@/generated/prisma/enums";
import { action, ActionError } from "@/lib/action";
import { getAiProvider } from "@/lib/ai";
import { isAiConfigured } from "@/lib/ai/config";
import { profileForPrompt } from "@/lib/ai/tasks/prompt-parts";
import { syncXBookmarks } from "@/lib/bookmarks/sync";
import { loadGitHubClientConfig, saveGitHubAccount } from "@/lib/github/oauth";
import { syncGitHubWork } from "@/lib/github/sync";
import { GoogleError } from "@/lib/google/errors";
import { sendColdEmail } from "@/lib/google/send";
import { normalizeDomain } from "@/lib/learning/chrome-history";
import { syncLearningHistory } from "@/lib/learning/sync";
import { prisma } from "@/lib/prisma";
import { loadProfile } from "@/lib/profile-data";
import { applySecretChange, GITHUB_CLIENT_SECRET, secretState, X_COOKIE_AUTH_TOKEN, X_COOKIE_CT0 } from "@/lib/secrets";
import { loadSettings, saveSettings } from "@/lib/settings-data";
import { resolveSyncWindow, syncRangeSchema } from "@/lib/sync-range";

import { runNightlyBriefingNow } from "./schedule";

const refreshAll = () => revalidatePath("/", "layout");

// ─── Nightly briefing & local paths ──────────────────────────────────────────

export const runNightlyBriefingAction = action(
  z.object({ range: syncRangeSchema.optional() }),
  async ({ range }, { toast }) => {
    const result = await runNightlyBriefingNow(range);
    refreshAll();
    if (!result) {
      toast("Nightly briefing sync is already running.");
      return null;
    }
    const window = resolveSyncWindow(range, { defaultDays: 7, maxDays: 90 });
    const rangeNote = window.isExplicit ? ` (${window.label})` : "";
    if (result.problems.length > 0) {
      toast(`Briefing synced${rangeNote} with notices: ${result.problems[0]}`);
    } else {
      toast(
        `Synced${rangeNote}: ${result.github.commits} commits, ${result.learning.youtubeCount + result.learning.vaultCount} study items, ${result.bookmarks.imported} new bookmarks.`,
      );
    }
    return result;
  },
);

export const saveNightlySettingsAction = action(
  z.strictObject({
    nightlyCronEnabled: z.boolean().optional(),
    nightlyCronHour: z.number().int().min(0).max(23).optional(),
    chromeHistoryPath: z.string().trim().max(500).optional(),
    fieldTheoryPath: z.string().trim().max(500).optional(),
  }),
  async ({ chromeHistoryPath, fieldTheoryPath, ...rest }) => {
    await saveSettings({
      ...rest,
      ...(chromeHistoryPath === undefined ? {} : { chromeHistoryPath: chromeHistoryPath || null }),
      ...(fieldTheoryPath === undefined ? {} : { fieldTheoryPath: fieldTheoryPath || null }),
    });
    refreshAll();
    return null;
  },
);

// ─── Multi-account GitHub ────────────────────────────────────────────────────

export const saveGitHubClientAction = action(
  z.strictObject({
    id: z.string().trim().max(300).optional(),
    secret: z
      .discriminatedUnion("action", [
        z.object({ action: z.literal("set"), value: z.string().trim().min(1).max(500) }),
        z.object({ action: z.literal("clear") }),
      ])
      .optional(),
  }),
  async ({ id, secret }, { toast }) => {
    const current = await loadSettings();
    await saveSettings({
      ...(id === undefined ? {} : { githubClientId: id || null }),
      ...(secret === undefined ? {} : { githubClientSecretEnc: applySecretChange(GITHUB_CLIENT_SECRET, current.githubClientSecretEnc, secret) }),
    });
    revalidatePath("/settings");
    toast("Saved GitHub OAuth app settings.");
    const cfg = await loadGitHubClientConfig();
    return { id: cfg.id, idState: cfg.idState, secretState: cfg.secretState };
  },
);

export const connectGitHubTokenAction = action(
  z.strictObject({
    token: z.string().trim().min(10, "Paste a valid GitHub Personal Access Token.").max(300),
    defaultArea: z.enum(WorkArea).default(WorkArea.PERSONAL),
  }),
  async ({ token, defaultArea }, { toast }) => {
    try {
      const account = await saveGitHubAccount({ token, scopes: "pat", defaultArea });
      refreshAll();
      toast(`Connected GitHub account @${account.username}.`);
      return { id: account.id, username: account.username };
    } catch (error) {
      throw new ActionError(error instanceof Error ? error.message : "Could not verify that GitHub token.");
    }
  },
);

export const disconnectGitHubAccountAction = action(z.object({ accountId: z.string().min(1) }), async ({ accountId }, { toast }) => {
  await prisma.gitHubAccount.deleteMany({ where: { id: accountId } });
  refreshAll();
  toast("Disconnected GitHub account.");
  return null;
});

export const updateGitHubAccountAreaAction = action(
  z.strictObject({ accountId: z.string().min(1), defaultArea: z.enum(WorkArea) }),
  async ({ accountId, defaultArea }, { toast }) => {
    await prisma.gitHubAccount.update({ where: { id: accountId }, data: { defaultArea } });
    refreshAll();
    toast("Updated account default work area.");
    return null;
  },
);

export const updateGitHubRepoConfigAction = action(
  z.strictObject({
    id: z.string().min(1),
    area: z.enum(WorkArea).optional(),
    pinned: z.boolean().optional(),
    nextStep: z.string().trim().max(300).optional(),
  }),
  async ({ id, ...data }) => {
    await prisma.gitHubRepoConfig.update({ where: { id }, data });
    refreshAll();
    return null;
  },
);

export const syncGitHubWorkAction = action(
  z.object({ range: syncRangeSchema.optional() }),
  async ({ range }, { toast }) => {
    const result = await syncGitHubWork({ range });
    refreshAll();
    const window = resolveSyncWindow(range, { defaultDays: 7, maxDays: 90 });
    const rangeNote = window.isExplicit ? ` (${window.label})` : "";
    toast(`GitHub synced${rangeNote}: ${result.commits} commits, ${result.openPrs} open PRs, ${result.openIssues} issues.`);
    return result;
  },
);

// ─── Cold outreach ───────────────────────────────────────────────────────────

export const createColdEmailAction = action(
  z.strictObject({
    googleAccountId: z.string().min(1).optional(),
    toName: z.string().trim().max(150).default(""),
    toEmail: z.email("Enter a valid recipient email address."),
    company: z.string().trim().max(150).default(""),
    role: z.string().trim().max(150).default(""),
    subject: z.string().trim().max(300).default(""),
    body: z.string().trim().max(15_000).default(""),
    notes: z.string().trim().max(2_000).default(""),
    followUpDays: z.number().int().min(1).max(30).optional(),
  }),
  async ({ followUpDays, ...data }, { toast }) => {
    const followUpAt = followUpDays ? new Date(Date.now() + followUpDays * 86_400_000) : null;
    const created = await prisma.coldEmail.create({
      data: {
        googleAccountId: data.googleAccountId || null,
        toName: data.toName,
        toEmail: data.toEmail.toLowerCase(),
        company: data.company,
        role: data.role,
        subject: data.subject,
        body: data.body,
        notes: data.notes,
        followUpAt,
      },
    });
    refreshAll();
    toast("Cold email draft saved.");
    return { id: created.id };
  },
);

export const updateColdEmailAction = action(
  z.strictObject({
    id: z.string().min(1),
    googleAccountId: z.string().nullable().optional(),
    toName: z.string().trim().max(150).optional(),
    toEmail: z.email("Enter a valid email address.").optional(),
    company: z.string().trim().max(150).optional(),
    role: z.string().trim().max(150).optional(),
    subject: z.string().trim().max(300).optional(),
    body: z.string().trim().max(15_000).optional(),
    status: z.enum(ColdEmailStatus).optional(),
    notes: z.string().trim().max(2_000).optional(),
    followUpAt: z.string().nullable().optional(),
  }),
  async ({ id, followUpAt, ...data }) => {
    await prisma.coldEmail.update({
      where: { id },
      data: {
        ...data,
        ...(followUpAt === undefined ? {} : { followUpAt: followUpAt ? new Date(followUpAt) : null }),
      },
    });
    refreshAll();
    return null;
  },
);

export const sendColdEmailAction = action(
  z.object({ id: z.string().min(1), attachBaseResume: z.boolean().optional() }),
  async ({ id, attachBaseResume }, { toast }) => {
    try {
      const { attachedResume } = await sendColdEmail(id, { attachBaseResume });
      refreshAll();
      toast(
        attachedResume
          ? `Cold email sent via Gmail with ${attachedResume} attached.`
          : "Cold email sent via Gmail. Replies will be tracked automatically.",
      );
      return null;
    } catch (error) {
      if (error instanceof GoogleError) throw new ActionError(error.message);
      throw error;
    }
  },
);

/** Creates (or updates) a cold email and sends it immediately via connected Gmail in one step. */
export const sendDirectColdEmailAction = action(
  z.strictObject({
    id: z.string().min(1).optional(),
    googleAccountId: z.string().min(1).optional(),
    toName: z.string().trim().max(150).default(""),
    toEmail: z.email("Enter a valid recipient email address."),
    company: z.string().trim().max(150).default(""),
    role: z.string().trim().max(150).default(""),
    subject: z.string().trim().min(1, "Add a subject line first.").max(300),
    body: z.string().trim().min(1, "Write a short message first.").max(15_000),
    notes: z.string().trim().max(2_000).default(""),
    followUpDays: z.number().int().min(1).max(30).optional(),
    attachBaseResume: z.boolean().default(false),
    bookmarkId: z.string().min(1).optional(),
    markBookmarkDone: z.boolean().default(false),
  }),
  async ({ id, followUpDays, attachBaseResume, bookmarkId, markBookmarkDone, ...data }, { toast }) => {
    const followUpAt = followUpDays ? new Date(Date.now() + followUpDays * 86_400_000) : null;
    const recordData = {
      googleAccountId: data.googleAccountId || null,
      toName: data.toName,
      toEmail: data.toEmail.toLowerCase(),
      company: data.company,
      role: data.role,
      subject: data.subject,
      body: data.body,
      notes: data.notes,
      followUpAt,
    };

    const record = id
      ? await prisma.coldEmail.update({ where: { id }, data: recordData })
      : await prisma.coldEmail.create({ data: recordData });

    try {
      const { attachedResume } = await sendColdEmail(record.id, { attachBaseResume });
      if (bookmarkId && markBookmarkDone) {
        await prisma.xBookmark
          .updateMany({ where: { id: bookmarkId }, data: { status: BookmarkStatus.DONE, snoozedUntil: null } })
          .catch(() => {});
      }
      refreshAll();
      toast(
        attachedResume
          ? `Sent via Gmail with ${attachedResume} attached.`
          : "Email sent via Gmail. Replies will be tracked automatically.",
      );
      return { id: record.id, attachedResume };
    } catch (error) {
      // Keep the saved draft so the user never loses what they wrote if Gmail fails.
      refreshAll();
      if (error instanceof GoogleError) throw new ActionError(`${error.message} (Draft saved.)`);
      throw error;
    }
  },
);

export const deleteColdEmailAction = action(z.object({ id: z.string().min(1) }), async ({ id }, { toast }) => {
  await prisma.coldEmail.deleteMany({ where: { id } });
  refreshAll();
  toast("Deleted cold email.");
  return null;
});

const coldDraftSchema = z.object({
  subject: z.string(),
  body: z.string(),
});

export const draftColdEmailAiAction = action(
  z.strictObject({
    toName: z.string().trim().max(150).default(""),
    company: z.string().trim().max(150).default(""),
    role: z.string().trim().max(150).default(""),
    context: z.string().trim().max(2_000).default(""),
  }),
  async ({ toName, company, role, context }) => {
    if (!(await isAiConfigured())) {
      throw new ActionError("Configure an AI provider in Settings → AI provider first.");
    }
    const [provider, profile] = await Promise.all([getAiProvider(), loadProfile()]);
    const answer = await provider.complete({
      system:
        "You write short, high-signal, human-sounding cold emails for a software engineer reaching out to founders/recruiters/engineers. Use ONLY real facts from the candidate's profile. Keep it under 120 words, zero fluff, clear ask.",
      messages: [
        {
          role: "user",
          content: [
            `Recipient: ${toName || "Hiring team"}`,
            company && `Company: ${company}`,
            role && `Target role: ${role}`,
            context && `Extra context: ${context}`,
            `Candidate profile:\n${profileForPrompt(profile)}`,
          ]
            .filter(Boolean)
            .join("\n\n"),
        },
      ],
      schema: coldDraftSchema,
      schemaName: "cold_email_draft",
      creativity: "BALANCED",
      effort: "low",
    });
    return { subject: answer.subject.trim(), body: answer.body.trim() };
  },
);

// ─── Learning Vault & Weekly Goals ───────────────────────────────────────────

export const addLearningResourceAction = action(
  z.strictObject({
    name: z.string().trim().min(1, "Give the website a name.").max(120),
    url: z.string().trim().min(3, "Enter the website URL.").max(500),
    topic: z.string().trim().max(100).default(""),
    notes: z.string().trim().max(500).default(""),
  }),
  async ({ name, url, topic, notes }, { toast }) => {
    const normalizedUrl = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    const domain = normalizeDomain(normalizedUrl);
    if (!domain) throw new ActionError("Enter a valid website URL or domain.");
    await prisma.learningResource.create({ data: { name, url: normalizedUrl, domain, topic, notes } });
    refreshAll();
    toast(`Added ${name} (${domain}) to your Learning Vault.`);
    return null;
  },
);

export const deleteLearningResourceAction = action(z.object({ id: z.string().min(1) }), async ({ id }, { toast }) => {
  await prisma.learningResource.deleteMany({ where: { id } });
  refreshAll();
  toast("Removed website from Vault.");
  return null;
});

export const addLearningGoalAction = action(
  z.strictObject({
    title: z.string().trim().min(1, "Write what you want to cover this week.").max(200),
    topic: z.string().trim().max(100).default(""),
  }),
  async ({ title, topic }, { toast }) => {
    await prisma.learningGoal.create({ data: { title, topic } });
    refreshAll();
    toast("Added weekly learning goal.");
    return null;
  },
);

export const toggleLearningGoalAction = action(
  z.strictObject({ id: z.string().min(1), done: z.boolean() }),
  async ({ id, done }) => {
    await prisma.learningGoal.update({
      where: { id },
      data: { done, completedAt: done ? new Date() : null },
    });
    refreshAll();
    return null;
  },
);

export const deleteLearningGoalAction = action(z.object({ id: z.string().min(1) }), async ({ id }) => {
  await prisma.learningGoal.deleteMany({ where: { id } });
  refreshAll();
  return null;
});

export const syncLearningHistoryAction = action(
  z.object({ range: syncRangeSchema.optional() }),
  async ({ range }, { toast }) => {
    const result = await syncLearningHistory({ range });
    refreshAll();
    if (!result.available) toast(result.error ?? "Could not read Chrome History.");
    else {
      const noiseNote = result.filteredNoise > 0 ? ` (${result.filteredNoise} clutter dropped by Jev)` : "";
      toast(
        `Scanned ${result.scannedCount} Chrome visits (${result.windowLabel}): ${result.vaultCount} study pages, ${result.youtubeCount} study videos${noiseNote}.`,
      );
    }
    return result;
  },
);

// ─── X Bookmarks (Field Theory) ──────────────────────────────────────────────

const xCookieChangeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("keep") }),
  z.object({ action: z.literal("set"), value: z.string().trim().min(8).max(600) }),
  z.object({ action: z.literal("clear") }),
]);

export const saveXCookiesAction = action(
  z.strictObject({
    ct0: xCookieChangeSchema,
    authToken: xCookieChangeSchema,
  }),
  async ({ ct0, authToken }, { toast }) => {
    const current = await loadSettings();
    const nextCt0 = applySecretChange(X_COOKIE_CT0, current.xCookieCt0Enc, ct0);
    const nextAuthToken = applySecretChange(X_COOKIE_AUTH_TOKEN, current.xCookieAuthTokenEnc, authToken);
    await saveSettings({
      xCookieCt0Enc: nextCt0,
      xCookieAuthTokenEnc: nextAuthToken,
    });
    revalidatePath("/settings");
    revalidatePath("/bookmarks");
    const ct0State = secretState(X_COOKIE_CT0, nextCt0);
    const authTokenState = secretState(X_COOKIE_AUTH_TOKEN, nextAuthToken);
    if (ct0State === "none" && authTokenState === "none") {
      toast("Cleared saved X session cookies. Field Theory will use your Chrome session.");
    } else if (ct0State === "set" && authTokenState === "set") {
      toast("Saved X session cookies (AES-256-GCM). Bookmark sync can now run even while Chrome is open.");
    } else {
      toast("Saved partial X cookies — add both ct0 and auth_token to enable direct sync.");
    }
    return { ct0State, authTokenState };
  },
);

export const syncBookmarksAction = action(
  z.object({
    runCli: z.boolean().default(true),
    reclassify: z.boolean().default(false),
    range: syncRangeSchema.optional(),
  }),
  async ({ runCli, reclassify, range }, { toast }) => {
    const result = await syncXBookmarks({ runCli, reclassify, range });
    refreshAll();
    const window = resolveSyncWindow(range, { defaultDays: 14, maxDays: 90 });
    const rangeNote = window.isExplicit ? ` (${window.label})` : "";
    if (result.error) toast(result.error);
    else if (result.cliWarning) {
      toast(
        `Couldn't fetch new X bookmarks: ${result.cliWarning}${result.imported > 0 ? ` (Imported ${result.imported} from local cache.)` : ""}`,
      );
    } else if (reclassify) {
      const label = result.classifier === "jev" ? "Jev" : result.classifier === "llm" ? "AI" : "rules";
      const clutterNote = result.filteredClutter > 0 ? `, ${result.filteredClutter} clutter archived` : "";
      toast(`Re-classified ${result.classified} bookmarks${rangeNote} with ${label}${clutterNote} (${result.totalUnread} unread).`);
    } else {
      const clutterNote = result.filteredClutter > 0 ? `, ${result.filteredClutter} clutter archived` : "";
      toast(`X Bookmarks synced${rangeNote}: ${result.imported} new, ${result.classified} classified${clutterNote} (${result.totalUnread} unread).`);
    }
    return result;
  },
);

export const updateBookmarkStatusAction = action(
  z.strictObject({
    id: z.string().min(1),
    status: z.enum(BookmarkStatus),
    snoozeDays: z.number().int().min(1).max(30).optional(),
  }),
  async ({ id, status, snoozeDays }) => {
    const snoozedUntil = status === BookmarkStatus.SNOOZED ? new Date(Date.now() + (snoozeDays ?? 3) * 86_400_000) : null;
    await prisma.xBookmark.update({ where: { id }, data: { status, snoozedUntil } });
    refreshAll();
    return null;
  },
);

export const deleteBookmarkAction = action(z.object({ id: z.string().min(1) }), async ({ id }, { toast }) => {
  await prisma.xBookmark.deleteMany({ where: { id } });
  refreshAll();
  toast("Removed bookmark.");
  return null;
});
