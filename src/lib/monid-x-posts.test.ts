import { describe, expect, it } from "vitest";

import { MONID_X_MAX_PAGE_ITEMS, monidTargets, normalizeMonidPosts, suggestMonidRoles, type MonidXPost } from "./monid-x-posts";

const post: MonidXPost = { postId: "123456789", sourceUrl: "https://x.com/i/web/status/123456789", author: "@team", text: "We're hiring:\nBackend Engineer\nProduct Designer" };
const item = { id: post.postId, url: "https://twitter.com/team/status/123456789?s=20", text: "  Original text\nApply: https://example.com/apply  ", authorUsername: "team", authorName: "Team", createdUtc: 1793510139 };
const output = (items: unknown[]) => ({ found: true, data: { items, nextCursor: "never-follow-this" } });

describe("Monid X source normalization", () => {

  it("does not rewrite the snapshot, canonicalizes only evidence URLs, and caps a valid single page to 10 posts", () => {
    expect(normalizeMonidPosts(output([item, item]))).toEqual([{ postId: post.postId, sourceUrl: post.sourceUrl, text: item.text, author: "@team", postedAt: new Date(item.createdUtc * 1000).toISOString() }]);
    expect(normalizeMonidPosts(output([{ ...item, authorUsername: null, authorName: null, createdUtc: null }]))[0]).toMatchObject({ author: "Unknown author" });
    const twentyDistinct = Array.from({ length: 20 }, (_, i) => ({ ...item, id: String(123456789 + i), url: `https://x.com/team/status/${123456789 + i}` }));
    expect(normalizeMonidPosts(output(twentyDistinct))).toHaveLength(10);
  });

  it("rejects invalid identity, over-limit pages and provider error bodies rather than saving partial results", () => {
    expect(() => normalizeMonidPosts(output([{ ...item, id: 123456789 }]))).toThrow("invalid");
    expect(() => normalizeMonidPosts(output([{ ...item, url: "https://x.com/team/status/555" }]))).toThrow("invalid");
    expect(() => normalizeMonidPosts(output(Array.from({ length: MONID_X_MAX_PAGE_ITEMS + 1 }, () => item)))).toThrow("over-limit");
    expect(() => normalizeMonidPosts({ ...output([item]), error: "upstream failure" })).toThrow("invalid");
    expect(() => normalizeMonidPosts({ found: true })).toThrow("invalid");
    expect(normalizeMonidPosts({ found: false, data: { items: [] } })).toEqual([]);
  });

  it("normalizes ScrapeCreators /twitter/search-posts output including note_tweet text, timestamps and 10-post cap", () => {
    const createdAt = "Thu Dec 03 18:45:00 +0000 2026";
    const scPost = {
      rest_id: "1999888777",
      url: "https://x.com/acme/status/1999888777",
      core: { user_results: { result: { core: { screen_name: "acme", name: "Acme" } } } },
      legacy: {
        id_str: "1999888777",
        full_text: "Short preview...",
        created_at: createdAt,
      },
      note_tweet: {
        note_tweet_results: {
          result: {
            text: "We are hiring a Staff Backend Engineer!\nApply: https://acme.com/careers",
          },
        },
      },
    };
    const fallbackPost = {
      rest_id: "1999888778",
      core: { user_results: { result: { legacy: { screen_name: "builder" } } } },
      legacy: {
        full_text: "Hiring Frontend Engineer — DM open",
        created_at: createdAt,
      },
    };
    expect(normalizeMonidPosts({ success: true, posts: [scPost, scPost, fallbackPost] })).toEqual([
      {
        postId: "1999888777",
        sourceUrl: "https://x.com/i/web/status/1999888777",
        text: "We are hiring a Staff Backend Engineer!\nApply: https://acme.com/careers",
        author: "@acme",
        postedAt: new Date(createdAt).toISOString(),
      },
      {
        postId: "1999888778",
        sourceUrl: "https://x.com/i/web/status/1999888778",
        text: "Hiring Frontend Engineer — DM open",
        author: "@builder",
        postedAt: new Date(createdAt).toISOString(),
      },
    ]);

    const fifteen = Array.from({ length: 15 }, (_, i) => ({
      rest_id: String(2000000 + i),
      legacy: { full_text: `Hiring Engineer #${i}`, created_at: createdAt },
    }));
    expect(normalizeMonidPosts({ success: true, posts: fifteen })).toHaveLength(10);
    expect(() => normalizeMonidPosts({ success: false, posts: [] })).toThrow("invalid");
    expect(() => normalizeMonidPosts({ success: true, posts: [{ ...scPost, url: "https://x.com/acme/status/999" }] })).toThrow("invalid");
  });

});

describe("review-only role suggestions", () => {
  it("keeps explicitly named roles separate in source order", () => {
    expect(suggestMonidRoles(post)).toEqual(["Backend Engineer", "Product Designer"]);
    expect(suggestMonidRoles({ ...post, text: "Hiring Backend Engineer and Product Designer" })).toEqual(suggestMonidRoles(post));
    expect(suggestMonidRoles({ ...post, text: "Hiring Product Designer and Backend Engineer" })).toEqual([...suggestMonidRoles(post)].reverse());
  });

  it("does not invent an implicit shared role or claim extraction succeeded without a title", () => {
    expect(suggestMonidRoles({ ...post, text: "Hiring frontend and backend engineers" })).toEqual([]);
    expect(suggestMonidRoles({ ...post, text: "We are growing! Apply: https://example.com/jobs" })).toEqual([]);
    expect(suggestMonidRoles({ ...post, text: "We're hiring a Founding Engineer, Agent Systems" })).toEqual(["Founding Engineer, Agent Systems"]);
  });

  it("extracts inline linked roles but never turns posting metadata into another vacancy", () => {
    expect(suggestMonidRoles({ ...post, text: "We’re hiring! Read about our latest job opening here: Network Security Engineer - https://t.co/job #Company" })).toEqual(["Network Security Engineer"]);
    expect(suggestMonidRoles({ ...post, text: "We're hiring! Click to apply: Software Engineer II (NST) - https://t.co/job #GameDevelopment" })).toEqual(["Software Engineer II (NST)"]);
    expect(suggestMonidRoles({ ...post, text: "📢 We're Hiring! | Software Engineer, AI Coding Evaluation (South Asia)\nAdditional Benefits: Accommodation Support and" })).toEqual(["Software Engineer, AI Coding Evaluation (South Asia)"]);
  });
});

describe("published application destinations", () => {
  it("keeps source evidence and application targets separate without inferring DMs or expanding links", () => {
    const text = `We're hiring!\nSend your resume to: hr@example.com\nApply:\nhttps://t.co/PublishedApply https://t.co/Media\nCareers: https://example.com/careers\nDM: https://x.com/messages/compose?recipient_id=123\n${post.sourceUrl}`;
    expect(monidTargets({ ...post, text })).toEqual([
      { kind: "email", address: "hr@example.com" },
      { kind: "careers", url: "https://t.co/PublishedApply" },
      { kind: "careers", url: "https://example.com/careers" },
      { kind: "dm", url: "https://x.com/messages/compose?recipient_id=123" },
    ]);
    expect(monidTargets({ ...post, text: "DM me for details. https://t.co/unlabeled" })).toEqual([]);
  });

  it("rejects unsafe links and unrelated contact mentions", () => {
    expect(monidTargets({ ...post, text: "Apply: http://127.0.0.1/apply\nApply: https://user:password@example.com/form\nNews by reporter@example.com" })).toEqual([]);
  });

  it("distinguishes published forms from generic job links without resolving short URLs", () => {
    const text = "Apply: https://forms.gle/team\nApply: https://docs.google.com/forms/d/team/viewform\nApply: https://example.com/jobs/engineer";
    expect(monidTargets({ ...post, text })).toEqual([
      { kind: "form", url: "https://forms.gle/team" },
      { kind: "form", url: "https://docs.google.com/forms/d/team/viewform" },
      { kind: "careers", url: "https://example.com/jobs/engineer" },
    ]);
  });
});
