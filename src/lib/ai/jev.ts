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
  JEV_THRESHOLDS,
  LEARNING_TOPICS,
  LEARNING_VISIT_QUESTIONS,
  type JevBookmarkCategory,
  type JevQuestion,
} from "./jev-questions";
import type { KeyState } from "./provider-options";

export { JEV_BOOKMARK_CATEGORIES, type JevBookmarkCategory, type JevQuestion } from "./jev-questions";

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

export const EMAIL_TRIAGE_CATEGORIES = ["job_reply", "cold_reply", "important", "noise"] as const;
export type EmailTriageCategory = (typeof EMAIL_TRIAGE_CATEGORIES)[number];

export type JevEmailClassification = {
  useful: boolean;
  category: EmailTriageCategory;
  needsDeepRead: boolean;
  signals: {
    isAutomatedClutter: number;
    isHiringRelated: number;
    isHumanDirect: number;
    needsAction: number;
  };
  model: string;
};

/**
 * System 1 email & spam triage via Jev:
 * Jev supplies 4 atomic judgments in parallel over `{ email: { from, subject, body } }`,
 * and this truth table combines them with code-known context (`linkedToApplication`,
 * `linkedToColdEmail`, `isSpam`) to decide usefulness, category, and System 2 escalation.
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
  } else if (isAutomatedClutter >= t.clutterYes && isHumanDirect < t.humanYes) {
    useful = false;
  } else {
    useful = isHumanDirect >= t.humanYes || needsAction >= t.actionYes || isAutomatedClutter < 0.4;
  }

  let category: EmailTriageCategory;
  if (input.linkedToColdEmail) {
    category = "cold_reply";
  } else if (input.linkedToApplication || (useful && isHiringRelated >= t.hiringYes)) {
    category = "job_reply";
  } else if (useful) {
    category = "important";
  } else {
    category = "noise";
  }

  const needsDeepRead =
    useful &&
    (linked || category === "job_reply" || category === "cold_reply" || needsAction >= t.actionYes);

  return {
    useful,
    category,
    needsDeepRead,
    signals: { isAutomatedClutter, isHiringRelated, isHumanDirect, needsAction },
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
