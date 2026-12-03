import { afterEach, describe, expect, it, vi } from "vitest";

import { encryptSecret, JEV_API_KEY } from "@/lib/secrets";

import {
  jevClassifyBookmark,
  jevClassifyEmail,
  jevClassifyLearningVisit,
  mapConcurrent,
  resolveJevConfig,
  summarizeEmailForJev,
} from "./jev";

const SECRET = "test-secret-that-is-at-least-32-characters-long";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Jev System 1 config", () => {
  it("resolves env key when no encrypted key is saved", () => {
    const cfg = resolveJevConfig(
      { jevApiKeyEnc: null, jevModel: null },
      { TYPESAFE_API_KEY: "ts_live_test_key", DOSSIER_JEV_MODEL: "jev-1.14.0" },
    );
    expect(cfg).toEqual({ apiKey: "ts_live_test_key", model: "jev-1.14.0", keyState: "env" });
  });

  it("prefers saved encrypted key over env key", () => {
    const enc = encryptSecret(JEV_API_KEY, "ts_saved_key", SECRET);
    const cfg = resolveJevConfig(
      { jevApiKeyEnc: enc, jevModel: "jev-latest" },
      { DOSSIER_JEV_API_KEY: "ts_env_key" },
      SECRET,
    );
    expect(cfg).toEqual({ apiKey: "ts_saved_key", model: "jev-latest", keyState: "set" });
  });
});

describe("Jev System 1 classifiers", () => {
  it("drops promotional clutter via truth table without System 2 escalation", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          model: "jev-1.14.0",
          answers: {
            is_automated_clutter: { type: "noul", noul: 0.96 },
            is_hiring_related: { type: "noul", noul: 0.02 },
            is_human_direct: { type: "noul", noul: 0.04 },
            needs_action: { type: "noul", noul: 0.05 },
            is_finance_or_account: { type: "noul", noul: 0.01 },
            has_specific_reply_kind: { type: "noul", noul: 0.03 },
            reply_kind: { type: "choice", choice: "OFFER", confidence: 0.6 },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const verdict = await jevClassifyEmail(
      {
        from: "Deals <promo@shop.example>",
        subject: "50% off weekend sale!",
        body: "Use code SAVE50 before midnight.",
        isSpam: false,
        linkedToApplication: false,
        linkedToColdEmail: false,
      },
      { apiKey: "ts_test" },
    );

    // Verify structured JSON state object & parallel reply_kind Choice were sent in one request
    const sentBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(sentBody.state).toMatchObject({ email: { subject: "50% off weekend sale!" } });
    expect(sentBody.questions).toHaveProperty("reply_kind");
    expect(sentBody.questions).toHaveProperty("has_specific_reply_kind");

    expect(verdict.useful).toBe(false);
    expect(verdict.category).toBe("noise");
    expect(verdict.kind).toBe("OTHER");
    expect(verdict.autoHandle).toBe(true);
    expect(verdict.needsDeepRead).toBe(false);
    expect(verdict.summary).toBe("Use code SAVE50 before midnight.");
    expect(verdict.model).toBe("jev-1.14.0");
  });

  it("rescues real hiring email from spam and classifies kind directly in Jev without slow System 2", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            model: "jev-1.14.0",
            answers: {
              is_automated_clutter: { type: "noul", noul: 0.08 },
              is_hiring_related: { type: "noul", noul: 0.94 },
              is_human_direct: { type: "noul", noul: 0.89 },
              needs_action: { type: "noul", noul: 0.91 },
              is_finance_or_account: { type: "noul", noul: 0.01 },
              has_specific_reply_kind: { type: "noul", noul: 0.95 },
              reply_kind: { type: "choice", choice: "INTERVIEW", confidence: 0.94 },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    const verdict = await jevClassifyEmail(
      {
        from: "Recruiter <recruiter@startup.io>",
        subject: "Interview times for Backend Engineer",
        body: "Hi Arya,\n\nAre you free Thursday at 2pm?",
        isSpam: true,
        linkedToApplication: false,
        linkedToColdEmail: false,
      },
      { apiKey: "ts_test" },
    );

    expect(verdict.useful).toBe(true);
    expect(verdict.category).toBe("job_reply");
    expect(verdict.kind).toBe("INTERVIEW");
    expect(verdict.autoHandle).toBe(false);
    expect(verdict.needsDeepRead).toBe(false);
    expect(verdict.summary).toBe("Are you free Thursday at 2pm?");
  });

  it("escalates linked application INTERVIEW to System 2, but handles linked REJECTION purely in Jev", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              model: "jev-1.14.0",
              answers: {
                is_automated_clutter: { type: "noul", noul: 0.05 },
                is_hiring_related: { type: "noul", noul: 0.96 },
                is_human_direct: { type: "noul", noul: 0.92 },
                needs_action: { type: "noul", noul: 0.9 },
                is_finance_or_account: { type: "noul", noul: 0.01 },
                has_specific_reply_kind: { type: "noul", noul: 0.97 },
                reply_kind: { type: "choice", choice: "INTERVIEW", confidence: 0.96 },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              model: "jev-1.14.0",
              answers: {
                is_automated_clutter: { type: "noul", noul: 0.3 },
                is_hiring_related: { type: "noul", noul: 0.98 },
                is_human_direct: { type: "noul", noul: 0.4 },
                needs_action: { type: "noul", noul: 0.04 },
                is_finance_or_account: { type: "noul", noul: 0.01 },
                has_specific_reply_kind: { type: "noul", noul: 0.96 },
                reply_kind: { type: "choice", choice: "REJECTION", confidence: 0.98 },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        ),
    );

    const interview = await jevClassifyEmail(
      {
        from: "Hiring Manager <hm@acme.io>",
        subject: "Re: Backend Engineer",
        body: "Let's meet Tuesday at 3pm IST. Can you confirm your notice period?",
        isSpam: false,
        linkedToApplication: true,
        linkedToColdEmail: false,
      },
      { apiKey: "ts_test" },
    );
    expect(interview.kind).toBe("INTERVIEW");
    expect(interview.needsDeepRead).toBe(true);
    expect(interview.autoHandle).toBe(false);

    const rejection = await jevClassifyEmail(
      {
        from: "Recruiting <no-reply@acme.io>",
        subject: "Update on your application",
        body: "Unfortunately we will not be moving forward at this time.",
        isSpam: false,
        linkedToApplication: true,
        linkedToColdEmail: false,
      },
      { apiKey: "ts_test" },
    );
    expect(rejection.kind).toBe("REJECTION");
    expect(rejection.autoHandle).toBe(true);
    expect(rejection.needsDeepRead).toBe(false);
  });

  it("classifies bank/billing alerts as finance and blocks non-hiring OFFER badges", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            model: "jev-1.14.0",
            answers: {
              is_automated_clutter: { type: "noul", noul: 0.72 },
              is_hiring_related: { type: "noul", noul: 0.02 },
              is_human_direct: { type: "noul", noul: 0.05 },
              needs_action: { type: "noul", noul: 0.3 },
              is_finance_or_account: { type: "noul", noul: 0.93 },
              has_specific_reply_kind: { type: "noul", noul: 0.75 },
              reply_kind: { type: "choice", choice: "OFFER", confidence: 0.7 },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    const finance = await jevClassifyEmail(
      {
        from: "Card Alerts <alerts@bank.example>",
        subject: "Monthly statement & credit offer",
        body: "Your April statement is ready for review.",
        isSpam: false,
        linkedToApplication: false,
        linkedToColdEmail: false,
      },
      { apiKey: "ts_test" },
    );

    expect(finance.useful).toBe(true);
    expect(finance.category).toBe("finance");
    expect(finance.kind).toBe("OTHER");
    expect(finance.needsDeepRead).toBe(false);
  });

  it("summarizes email body deterministically by skipping salutations and collapsing whitespace", () => {
    expect(
      summarizeEmailForJev({
        subject: "Re: Backend Role",
        body: "Hi Arya,\n\nThanks for applying! We'd love to schedule a 30-min chat.\nBest,\nMaya",
      }),
    ).toBe("Thanks for applying! We'd love to schedule a 30-min chat. Best,");
    expect(summarizeEmailForJev({ subject: "Invoice #42", body: "   \n  " })).toBe("Invoice #42");
  });

  it("classifies useful bookmarks and maps companion Noul=no to other/clutter", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              model: "jev-1.14.0",
              answers: {
                fits_dev_category: { type: "noul", noul: 0.93 },
                category: { type: "choice", choice: "repo", confidence: 0.91 },
                revisit_value: { type: "score", score: 2.7 },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              model: "jev-1.14.0",
              answers: {
                fits_dev_category: { type: "noul", noul: 0.12 },
                category: { type: "choice", choice: "idea", confidence: 0.4 },
                revisit_value: { type: "score", score: 0.2 },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        ),
    );

    const useful = await jevClassifyBookmark(
      { author: "@dev", text: "Open-sourced our fast Go distributed cache: github.com/acme/cache", url: "https://x.com/dev/status/1" },
      { apiKey: "ts_test" },
    );
    expect(useful.useful).toBe(true);
    expect(useful.category).toBe("repo");
    expect(useful.actionHint).toBe("Check GitHub repo");

    const clutter = await jevClassifyBookmark(
      { author: "@memes", text: "me staring at my monitor on Monday morning lol", url: "https://x.com/memes/status/2" },
      { apiKey: "ts_test" },
    );
    expect(clutter.useful).toBe(false);
    expect(clutter.category).toBe("other");
  });

  it("classifies Chrome learning visits using companion Noul for topic", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            model: "jev-1.14.0",
            answers: {
              is_technical_study: { type: "noul", noul: 0.91 },
              has_specific_topic: { type: "noul", noul: 0.88 },
              topic: { type: "choice", choice: "System Design", confidence: 0.88 },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    const verdict = await jevClassifyLearningVisit(
      { kind: "youtube", title: "Raft Consensus Algorithm Deep Dive", domain: "youtube.com", url: "https://www.youtube.com/watch?v=abc" },
      { apiKey: "ts_test" },
    );

    expect(verdict.isLearning).toBe(true);
    expect(verdict.topic).toBe("System Design");
  });

  it("preserves order in mapConcurrent", async () => {
    const out = await mapConcurrent([1, 2, 3, 4, 5], 2, async (n) => n * 10);
    expect(out).toEqual([10, 20, 30, 40, 50]);
  });
});
