/**
 * Centralized TypeSafe AI (Jev System One) question definitions, criteria, and
 * truth-table thresholds for Dossier.
 *
 * Follows TypeSafe System One craft:
 * - Judgments from Jev, decisions in code (explicit truth tables below).
 * - Structured JSON state with backtick path references (`email.body`, `bookmark.text`).
 * - One atomic judgment per question, bundled in parallel in a single request.
 * - Companion Nouls instead of catch-all "other" / "general" Choice options.
 */

export type JevQuestion =
  | { type: "noul"; instructions: string; criteria?: { true: string; false: string } }
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "score"; instructions: string; criteria: string[] };

// ─── Thresholds (0.7 strong yes / 0.3 strong no; middle band handled explicitly) ───

export const JEV_THRESHOLDS = {
  email: {
    clutterYes: 0.7,
    hiringYes: 0.55,
    humanYes: 0.55,
    actionYes: 0.5,
    financeYes: 0.65,
    specificKindYes: 0.55,
    spamRescueMinSignal: 0.65,
  },
  bookmark: {
    usefulYes: 0.5,
    usefulNo: 0.3,
    minPriorityWhenUncertain: 1.5,
  },
  learning: {
    youtubeStudyYes: 0.55,
    generalWebStudyYes: 0.7,
    specificTopicYes: 0.5,
  },
} as const;

// ─── Email & Spam Classification Questions ──────────────────────────────────

export const JEV_REPLY_KIND_CHOICES = ["INTERVIEW", "OFFER", "REJECTION", "QUESTION", "ACKNOWLEDGEMENT"] as const;
export type JevReplyKindChoice = (typeof JEV_REPLY_KIND_CHOICES)[number];

export const JEV_EMAIL_KINDS = [...JEV_REPLY_KIND_CHOICES, "OTHER"] as const;
export type JevEmailKind = (typeof JEV_EMAIL_KINDS)[number];

/**
 * Single-request parallel System One email classification questions:
 * - 5 atomic Nouls score clutter, hiring relevance, human authorship, actionability, and finance/security alerts.
 * - Companion Noul (`has_specific_reply_kind`) gates the 5-option `reply_kind` Choice so non-matching
 *   correspondence maps cleanly to `"OTHER"` in code without a catch-all option diluting Choice probabilities.
 */
export const EMAIL_TRIAGE_QUESTIONS = {
  is_automated_clutter: {
    type: "noul",
    instructions: "Is `email` automated bulk mail such as a newsletter, promotional offer, marketing campaign, or social alert?",
    criteria: {
      true: "A mass-sent newsletter, discount promo, product marketing email, digest, or automated social notification",
      false: "A direct message, personal communication, hiring update, security/billing notice, or human reply",
    },
  },
  is_hiring_related: {
    type: "noul",
    instructions: "Is `email` about a job application, recruiter outreach, interview, technical assessment, or job offer?",
    criteria: {
      true: "Mentions an open role, application status, recruiter contact, interview scheduling, coding test, rejection, or offer",
      false: "Unrelated to hiring, recruiting, or job applications",
    },
  },
  is_human_direct: {
    type: "noul",
    instructions: "Was `email` written directly by a real person to the recipient?",
    criteria: {
      true: "Personal or work correspondence authored by an individual for this recipient",
      false: "Generated automatically by a system, mailing list, or bulk campaign",
    },
  },
  needs_action: {
    type: "noul",
    instructions: "Does `email.body` ask a question, propose a meeting time, or expect a reply or next step from the recipient?",
    criteria: {
      true: "Contains a question, scheduling request, deadline, link to complete an assessment, or clear reply expectation",
      false: "Informational only, receipt, passive update, or promotional copy requiring no response",
    },
  },
  is_finance_or_account: {
    type: "noul",
    instructions: "Is `email` a financial, billing, bank, invoice, tax, or urgent account security notice?",
    criteria: {
      true: "Bank alert, invoice, payment receipt, subscription charge, tax notice, or account security warning",
      false: "Hiring message, personal conversation, marketing newsletter, or general non-financial update",
    },
  },
  has_specific_reply_kind: {
    type: "noul",
    instructions:
      "Does `email` clearly fit one of: interview invitation, job offer, application rejection, application acknowledgement, or a specific question/assessment request?",
    criteria: {
      true: "Clearly invites to an interview or meeting, extends a job offer, declines a job application, confirms receiving an application, or asks the recipient a question or coding assessment",
      false: "General announcement, newsletter, receipt, routine FYI update, or correspondence outside those five specific kinds",
    },
  },
  reply_kind: {
    type: "choice",
    instructions: "Which kind of message best describes `email`?",
    criteria: {
      INTERVIEW: "Invites the recipient to an interview, screening call, or meeting, or proposes or confirms a meeting time",
      OFFER: "Extends a job offer, compensation package, or employment contract",
      REJECTION: "Declines a job application or states the employer will not move forward",
      QUESTION: "Asks the recipient specific questions, requests information, or assigns a coding test or technical assessment",
      ACKNOWLEDGEMENT: "Automatic or brief confirmation that a job application or submission was received",
    },
  },
} as const satisfies Record<string, JevQuestion>;

// ─── X Bookmark Triage Questions ──────────────────────────────────────────────

export const JEV_BOOKMARK_CHOICE_CATEGORIES = ["job", "repo", "tool", "article", "tutorial", "idea"] as const;
export type JevBookmarkChoiceCategory = (typeof JEV_BOOKMARK_CHOICE_CATEGORIES)[number];

export const JEV_BOOKMARK_CATEGORIES = [...JEV_BOOKMARK_CHOICE_CATEGORIES, "other"] as const;
export type JevBookmarkCategory = (typeof JEV_BOOKMARK_CATEGORIES)[number];

export const BOOKMARK_ACTION_HINTS: Record<JevBookmarkCategory, string> = {
  job: "Review hiring post & apply",
  repo: "Check GitHub repo",
  tool: "Try dev tool",
  article: "Read technical post",
  tutorial: "Study guide / tutorial",
  idea: "Note project idea",
  other: "Low-signal clutter (auto-archived)",
};

/**
 * Companion Noul (`fits_dev_category`) replaces an "other" Choice option so
 * Choice probabilities stay sharp across the 6 concrete bookmark categories.
 */
export const BOOKMARK_TRIAGE_QUESTIONS = {
  fits_dev_category: {
    type: "noul",
    instructions: "Does `bookmark.text` share a concrete software engineering resource, job opening, repo, tool, article, tutorial, or project idea?",
    criteria: {
      true: "Contains a real hiring post, code repository, developer tool, technical article, learning guide, or actionable engineering idea",
      false: "A meme, joke, personal banter, hot take, political commentary, or engagement bait with no concrete technical or career takeaway",
    },
  },
  category: {
    type: "choice",
    instructions: "Which category best describes `bookmark.text`?",
    criteria: {
      job: "Hiring announcement, open engineering role, internship, or referral invitation",
      repo: "GitHub repository, open-source library, framework, or code release",
      tool: "Developer tool, CLI, SaaS app, AI product, or workflow utility",
      article: "Technical blog post, architecture write-up, engineering thread, or paper",
      tutorial: "Course, coding roadmap, cheat sheet, or step-by-step learning guide",
      idea: "Startup idea, side-project concept, product insight, or career strategy",
    },
  },
  revisit_value: {
    type: "score",
    instructions: "How valuable is `bookmark.text` for a software engineer to revisit this week?",
    criteria: [
      "Low-signal meme, joke, or fluff that adds nothing on revisit",
      "Mildly interesting post to skim if there is spare time",
      "Solid technical resource, repo, tool, or tutorial worth checking soon",
      "High-value hiring opportunity, standout open-source release, or must-read deep dive",
    ],
  },
} as const satisfies Record<string, JevQuestion>;

// ─── Chrome Learning History Questions ────────────────────────────────────────

export const LEARNING_TOPICS = ["DSA", "System Design", "Backend", "Frontend", "AI & ML", "DevOps", "Career"] as const;
export type LearningTopic = (typeof LEARNING_TOPICS)[number];

/**
 * Companion Noul (`has_specific_topic`) replaces a catch-all "General" option
 * inside Choice; code falls back to "General" when no specific topic fits.
 */
export const LEARNING_VISIT_QUESTIONS = {
  is_technical_study: {
    type: "noul",
    instructions: "Is `visit` technical learning or documentation material for software engineering, computer science, or tech interviews?",
    criteria: {
      true: "Programming tutorial, API docs, DSA problem, system design lecture, AI/ML paper, DevOps guide, or engineering career prep",
      false: "Music, gaming, comedy, vlog, sports, shopping, social media feed, account login, or casual entertainment browsing",
    },
  },
  has_specific_topic: {
    type: "noul",
    instructions: "Does `visit.title` clearly map to one of DSA, System Design, Backend, Frontend, AI & ML, DevOps, or Career prep?",
    criteria: {
      true: "The title clearly indicates one of those seven engineering study areas",
      false: "Broad, ambiguous, or unrelated to those seven specific areas",
    },
  },
  topic: {
    type: "choice",
    instructions: "Which engineering study topic does `visit.title` belong to?",
    criteria: {
      DSA: "Data structures, algorithms, LeetCode, or competitive programming",
      "System Design": "Distributed systems, databases, architecture, scaling, or networking",
      Backend: "APIs, Go, Node.js, Python, Rust, SQL, servers, or backend frameworks",
      Frontend: "React, Next.js, TypeScript, CSS, UI engineering, or browser internals",
      "AI & ML": "LLMs, machine learning, neural networks, AI agents, or prompt engineering",
      DevOps: "Docker, Kubernetes, Linux, CI/CD, cloud infrastructure, or Git",
      Career: "Resumes, coding interviews, job search, or engineering career growth",
    },
  },
} as const satisfies Record<string, JevQuestion>;
