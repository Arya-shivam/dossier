import "server-only";

import { env } from "@/lib/env";
import { decryptSecret, JEV_API_KEY, secretState } from "@/lib/secrets";
import { loadSettings } from "@/lib/settings-data";
import type { SettingsData } from "@/lib/settings";

import { DEFAULT_JEV_MODEL, type JevSettingsView } from "./jev-options";
import {
  BOOKMARK_ACTION_HINTS,
  BOOKMARK_TRIAGE_QUESTIONS,
  EMAIL_TRIAGE_QUESTIONS,
  JEV_BOOKMARK_CHOICE_CATEGORIES,
  JEV_REPLY_KIND_CHOICES,
  JEV_THRESHOLDS,
  LEARNING_TOPICS,
  LEARNING_VISIT_QUESTIONS,
  type JevBookmarkCategory,
  type JevEmailKind,
  type JevQuestion,
} from "./jev-questions";
import type { KeyState } from "./provider-options";

export {
  JEV_BOOKMARK_CATEGORIES,
  JEV_EMAIL_KINDS,
  type JevBookmarkCategory,
  type JevEmailKind,
  type JevQuestion,
} from "./jev-questions";

const JEV_ENDPOINT = "https://api.typesafe.ai/v1/systemone";
const DEFAULT_TIMEOUT_MS = 12_000;

export class JevError extends Error {
  override name = "JevError";
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export type JevAnswer =
  | { type: "noul"; noul: number }
  | { type: "choice"; choice: string; confidence?: number; probabilities?: Record<string, number> }
  | { type: "score"; score: number; confidence?: number; legend?: Record<string, string>; probabilities?: Record<string, number> };

export type JevResponse = {
  model: string;
  answers: Record<string, JevAnswer>;
  usage?: { input_tokens?: number; output_tokens?: number };
};

export type ResolvedJevConfig = {
  apiKey: string | null;
  model: string;
  keyState: KeyState;
};

/** Resolves the Jev API key and model from Settings first, then env fallbacks. */
export function resolveJevConfig(
  saved: Pick<SettingsData, "jevApiKeyEnc" | "jevModel">,
  sourceEnv: { DOSSIER_JEV_API_KEY?: string; TYPESAFE_API_KEY?: string; DOSSIER_JEV_MODEL?: string } = env,
  secret?: string,
): ResolvedJevConfig {
  const model = saved.jevModel?.trim() || sourceEnv.DOSSIER_JEV_MODEL?.trim() || DEFAULT_JEV_MODEL;
  const envKey = sourceEnv.DOSSIER_JEV_API_KEY?.trim() || sourceEnv.TYPESAFE_API_KEY?.trim() || null;

  if (saved.jevApiKeyEnc) {
    const state = secretState(JEV_API_KEY, saved.jevApiKeyEnc, secret);
    if (state === "set") {
      return { apiKey: decryptSecret(JEV_API_KEY, saved.jevApiKeyEnc, secret), model, keyState: "set" };
    }
    return { apiKey: envKey, model, keyState: "unreadable" };
  }

  if (envKey) {
    return { apiKey: envKey, model, keyState: "env" };
  }

  return { apiKey: null, model, keyState: "none" };
}

export async function loadJevConfig(): Promise<ResolvedJevConfig> {
  const saved = await loadSettings();
  return resolveJevConfig(saved);
}

export async function loadJevSettingsView(): Promise<JevSettingsView> {
  const { model, keyState } = await loadJevConfig();
  return { model, keyState };
}

export async function isJevConfigured(): Promise<boolean> {
  const { apiKey } = await loadJevConfig();
  return Boolean(apiKey);
}

/** Sends a single System One request to TypeSafe AI's Jev API (`POST /v1/systemone`). */
export async function askJev(
  body: {
    state: string | Record<string, unknown> | unknown[];
    questions: Record<string, JevQuestion>;
    model?: string;
  },
  options: { apiKey?: string; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<JevResponse> {
  const config = options.apiKey ? { apiKey: options.apiKey, model: body.model ?? DEFAULT_JEV_MODEL } : await loadJevConfig();
  const apiKey = options.apiKey ?? config.apiKey;
  if (!apiKey) {
    throw new JevError("Jev API key is not configured. Add it in Settings → AI provider.");
  }

  const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

  let res: Response;
  try {
    res = await fetch(JEV_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: body.model ?? config.model ?? DEFAULT_JEV_MODEL,
        state: body.state,
        questions: body.questions,
      }),
      signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new JevError("Jev API timed out. Try again in a moment.");
    }
    throw new JevError(error instanceof Error ? error.message : "Could not reach api.typesafe.ai.");
  }

  if (!res.ok) {
    const raw = await res.text().catch(() => "");
    let detail = raw.slice(0, 200);
    try {
      const parsed = JSON.parse(raw) as { error?: { message?: string } | string; message?: string; detail?: string };
      detail =
        (typeof parsed.error === "string" ? parsed.error : parsed.error?.message) ||
        parsed.message ||
        parsed.detail ||
        detail;
    } catch {
      // Keep raw snippet
    }
    if (res.status === 401 || res.status === 403) {
      throw new JevError("Jev rejected the API key. Check that you pasted the full key from TypeSafe AI.", res.status);
    }
    throw new JevError(detail ? `Jev API error (${res.status}): ${detail}` : `Jev API returned ${res.status}.`, res.status);
  }

  return (await res.json()) as JevResponse;
}

/** Verifies the saved Jev API key and model with a minimal structured System One call. */
export async function testJevConnection(): Promise<{ model: string; latencyMs: number }> {
  const started = performance.now();
  const response = await askJev(
    {
      state: {
        email: {
          subject: "Interview invitation for Senior Software Engineer",
          body: "Hi, we would love to schedule a 45-minute technical interview next Tuesday.",
        },
      },
      questions: {
        is_hiring_related: EMAIL_TRIAGE_QUESTIONS.is_hiring_related,
      },
    },
    { timeoutMs: 15_000 },
  );
  return {
    model: response.model || DEFAULT_JEV_MODEL,
    latencyMs: Math.max(1, Math.round(performance.now() - started)),
  };
}

/** Runs an async mapper with bounded concurrency so batch Jev triage finishes in ~1-2 seconds. */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        results[index] = await fn(items[index]!, index);
      }
    }),
  );
  return results;
}

function readNoul(answers: Record<string, JevAnswer>, key: string, fallback = 0.5): number {
  const ans = answers[key];
  if (ans && ans.type === "noul" && typeof ans.noul === "number" && Number.isFinite(ans.noul)) {
    return ans.noul;
  }
  return fallback;
}

function readChoice<T extends string>(answers: Record<string, JevAnswer>, key: string, allowed: readonly T[], fallback: T): T {
  const ans = answers[key];
  if (ans && ans.type === "choice" && allowed.includes(ans.choice as T)) {
    return ans.choice as T;
  }
  return fallback;
}

function readScore(answers: Record<string, JevAnswer>, key: string, fallback = 1): number {
  const ans = answers[key];
  if (ans && ans.type === "score" && typeof ans.score === "number" && Number.isFinite(ans.score)) {
    return ans.score;
  }
  return fallback;
}

// ─── Domain Classifiers (Judgments from Jev, Truth Tables in Code) ───────────

export const EMAIL_TRIAGE_CATEGORIES = ["job_reply", "cold_reply", "important", "finance", "noise"] as const;
export type EmailTriageCategory = (typeof EMAIL_TRIAGE_CATEGORIES)[number];

export type JevEmailClassification = {
  useful: boolean;
  category: EmailTriageCategory;
  kind: JevEmailKind;
  autoHandle: boolean;
  summary: string;
  /** True only when free-form System 2 extraction (calendar confirmedAt / questions[]) is genuinely needed. */
  needsDeepRead: boolean;
  signals: {
    isAutomatedClutter: number;
    isHiringRelated: number;
    isHumanDirect: number;
    needsAction: number;
    isFinanceOrAccount: number;
    hasSpecificReplyKind: number;
  };
  model: string;
};

const GREETING_LINE = /^(hi|hello|hey|dear|good\s+(morning|afternoon|evening)|greetings)\b[^.!?\n]{0,45}[,:!]?\s*$/i;

/**
 * Extracts a crisp one-line summary from an email's body/subject so Jev-classified
 * mail renders cleanly in Inbox, Conversation, and Daily Digest without a slow System 2 LLM call.
 */
export function summarizeEmailForJev(input: { subject: string; body: string }): string {
  const cleanedLines = input.body
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/https?:\/\/\S{45,}/g, "[link]").replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0 && !line.startsWith(">") && !/^[-_=*]{3,}$/.test(line));

  // Skip leading salutation lines like "Hi Arya," when followed by real content.
  while (cleanedLines.length > 1 && GREETING_LINE.test(cleanedLines[0]!)) {
    cleanedLines.shift();
  }

  const candidate = cleanedLines.slice(0, 2).join(" ").trim() || input.subject.trim();
  if (!candidate) return "";
  if (candidate.length <= 180) return candidate;
  const cut = candidate.slice(0, 177);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 100 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/**
 * System 1 primary email & spam classifier via Jev:
 * Jev evaluates 7 atomic questions in parallel over `{ email: { from, subject, body } }`
 * in a single ~100–250ms request, and this explicit truth table computes `useful`,
 * `category`, `kind` (ReplyKind), `autoHandle`, deterministic `summary`, and whether
 * System 2 (`readReply`) is needed solely for free-form interview/question extraction.
 */
export async function jevClassifyEmail(
  input: {
    from: string;
    subject: string;
    body: string;
    isSpam: boolean;
    linkedToApplication: boolean;
    linkedToColdEmail: boolean;
  },
  options: { apiKey?: string; model?: string; signal?: AbortSignal } = {},
): Promise<JevEmailClassification> {
  const res = await askJev(
    {
      model: options.model,
      state: {
        email: {
          from: input.from,
          subject: input.subject || "(no subject)",
          body: input.body.slice(0, 1800),
        },
      },
      questions: EMAIL_TRIAGE_QUESTIONS,
    },
    { apiKey: options.apiKey, signal: options.signal },
  );

  const isAutomatedClutter = readNoul(res.answers, "is_automated_clutter", 0.5);
  const isHiringRelated = readNoul(res.answers, "is_hiring_related", 0.5);
  const isHumanDirect = readNoul(res.answers, "is_human_direct", 0.5);
  const needsAction = readNoul(res.answers, "needs_action", 0.5);
  const isFinanceOrAccount = readNoul(res.answers, "is_finance_or_account", 0.0);
  const hasSpecificReplyKind = readNoul(res.answers, "has_specific_reply_kind", 0.0);
  const pickedKind = readChoice(res.answers, "reply_kind", JEV_REPLY_KIND_CHOICES, "QUESTION");
  const t = JEV_THRESHOLDS.email;

  // Explicit truth table in code:
  const linked = input.linkedToApplication || input.linkedToColdEmail;
  let useful: boolean;
  if (linked) {
    useful = true;
  } else if (input.isSpam) {
    // Higher bar to rescue from Spam: must clearly be hiring or a real direct human, not bulk clutter.
    useful =
      isAutomatedClutter < t.clutterYes &&
      (isHiringRelated >= t.spamRescueMinSignal || isHumanDirect >= t.spamRescueMinSignal);
  } else if (isHiringRelated >= t.hiringYes) {
    useful = true;
  } else if (isAutomatedClutter >= t.clutterYes && isHumanDirect < t.humanYes && isFinanceOrAccount < t.financeYes) {
    useful = false;
  } else {
    useful =
      isHumanDirect >= t.humanYes ||
      needsAction >= t.actionYes ||
      isFinanceOrAccount >= t.financeYes ||
      isAutomatedClutter < 0.4;
  }

  let category: EmailTriageCategory;
  if (input.linkedToColdEmail) {
    category = "cold_reply";
  } else if (input.linkedToApplication || (useful && isHiringRelated >= t.hiringYes)) {
    category = "job_reply";
  } else if (useful && isFinanceOrAccount >= t.financeYes) {
    category = "finance";
  } else if (useful) {
    category = "important";
  } else {
    category = "noise";
  }

  // Companion Noul gates `reply_kind` Choice; hiring-only kinds (`OFFER`/`REJECTION`/`ACKNOWLEDGEMENT`)
  // also require hiring/linked context so bank/promo "offers" never get job-offer badges.
  let kind: JevEmailKind = "OTHER";
  if (useful && hasSpecificReplyKind >= t.specificKindYes) {
    const hiringOnlyKind =
      pickedKind === "OFFER" || pickedKind === "REJECTION" || pickedKind === "ACKNOWLEDGEMENT";
    kind = hiringOnlyKind && category !== "job_reply" && !linked ? "OTHER" : pickedKind;
  }

  const autoHandle =
    kind === "ACKNOWLEDGEMENT" ||
    kind === "REJECTION" ||
    (!useful && !linked);

  // Jev completes ~95% of email classification directly; only escalate to slow System 2 LLM
  // when a linked Application reply needs free-form calendar timestamp (`confirmedAt`) or `questions[]` extraction.
  const needsDeepRead =
    useful &&
    input.linkedToApplication &&
    (kind === "INTERVIEW" || kind === "QUESTION");

  return {
    useful,
    category,
    kind,
    autoHandle,
    summary: summarizeEmailForJev({ subject: input.subject, body: input.body }),
    needsDeepRead,
    signals: {
      isAutomatedClutter,
      isHiringRelated,
      isHumanDirect,
      needsAction,
      isFinanceOrAccount,
      hasSpecificReplyKind,
    },
    model: res.model || options.model || DEFAULT_JEV_MODEL,
  };
}

export type JevBookmarkClassification = {
  useful: boolean;
  usefulScore: number;
  category: JevBookmarkCategory;
  priority: number;
  actionHint: string;
  model: string;
};

/**
 * System 1 X bookmark triage via Jev:
 * Uses a companion Noul (`fits_dev_category`) alongside a 6-option Choice and Score
 * so low-signal clutter is separated cleanly in code without an "other" option
 * competing for Choice probability.
 */
export async function jevClassifyBookmark(
  input: { author: string; text: string; url: string },
  options: { apiKey?: string; model?: string; signal?: AbortSignal } = {},
): Promise<JevBookmarkClassification> {
  const res = await askJev(
    {
      model: options.model,
      state: {
        bookmark: {
          author: input.author || "unknown",
          text: input.text.slice(0, 1200),
          url: input.url,
        },
      },
      questions: BOOKMARK_TRIAGE_QUESTIONS,
    },
    { apiKey: options.apiKey, signal: options.signal },
  );

  const usefulScore = readNoul(res.answers, "fits_dev_category", 0.5);
  const pickedCategory = readChoice(res.answers, "category", JEV_BOOKMARK_CHOICE_CATEGORIES, "article");
  const priority = readScore(res.answers, "revisit_value", 1.5);
  const t = JEV_THRESHOLDS.bookmark;

  // Explicit truth table handling strong yes, strong no, and the uncertain middle band:
  const useful =
    usefulScore >= t.usefulYes
      ? true
      : usefulScore <= t.usefulNo
        ? false
        : priority >= t.minPriorityWhenUncertain;

  const category: JevBookmarkCategory = useful ? pickedCategory : "other";

  return {
    useful,
    usefulScore,
    category,
    priority,
    actionHint: BOOKMARK_ACTION_HINTS[category],
    model: res.model || options.model || DEFAULT_JEV_MODEL,
  };
}

export type JevLearningClassification = {
  isLearning: boolean;
  score: number;
  topic: string;
  model: string;
};

/**
 * System 1 Chrome history filter via Jev:
 * Companion Noul (`has_specific_topic`) gates the 7-option topic Choice;
 * code sets stricter thresholds for un-whitelisted general web pages (`0.7`)
 * than for YouTube watch videos (`0.55`).
 */
export async function jevClassifyLearningVisit(
  input: { kind: "youtube" | "vault" | "web"; title: string; domain: string; url: string },
  options: { apiKey?: string; model?: string; signal?: AbortSignal } = {},
): Promise<JevLearningClassification> {
  const res = await askJev(
    {
      model: options.model,
      state: {
        visit: {
          kind: input.kind === "youtube" ? "YouTube video" : "Web page",
          domain: input.domain,
          title: input.title,
          url: input.url.slice(0, 300),
        },
      },
      questions: LEARNING_VISIT_QUESTIONS,
    },
    { apiKey: options.apiKey, signal: options.signal },
  );

  const score = readNoul(res.answers, "is_technical_study", 0.5);
  const hasSpecificTopic = readNoul(res.answers, "has_specific_topic", 0.5);
  const pickedTopic = readChoice(res.answers, "topic", LEARNING_TOPICS, "Backend");
  const t = JEV_THRESHOLDS.learning;

  const threshold = input.kind === "web" ? t.generalWebStudyYes : t.youtubeStudyYes;
  const isLearning = score >= threshold;
  const topic = hasSpecificTopic >= t.specificTopicYes ? pickedTopic : "General";

  return {
    isLearning,
    score,
    topic,
    model: res.model || options.model || DEFAULT_JEV_MODEL,
  };
}
