import { afterEach, describe, expect, it, vi } from "vitest";

import { encryptSecret, JEV_API_KEY } from "@/lib/secrets";

import { jevClassifyBookmark, jevClassifyEmail, jevClassifyLearningVisit, mapConcurrent, resolveJevConfig } from "./jev";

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

    // Verify structured JSON state object was sent
    const sentBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(sentBody.state).toMatchObject({ email: { subject: "50% off weekend sale!" } });

    expect(verdict.useful).toBe(false);
    expect(verdict.category).toBe("noise");
    expect(verdict.needsDeepRead).toBe(false);
    expect(verdict.model).toBe("jev-1.14.0");
  });

  it("rescues real hiring email from spam and requests System 2 deep read", async () => {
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
        body: "Are you free Thursday at 2pm?",
        isSpam: true,
        linkedToApplication: false,
        linkedToColdEmail: false,
      },
      { apiKey: "ts_test" },
    );

    expect(verdict.useful).toBe(true);
    expect(verdict.category).toBe("job_reply");
    expect(verdict.needsDeepRead).toBe(true);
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
