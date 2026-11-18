import { describe, expect, it } from "vitest";
import { z } from "zod";

import { canonicalXSourceUrl, safeOpportunityUrl } from "./discovery";
import { categorizeOpportunity, externalPostingId, externalPostingInputSchema, externalPostingSchema, parseOpportunityMetadata } from "./opportunities";

const input = {
  post_id: "123456789",
  role_key: " Backend Engineer ",
  source_url: "https://twitter.com/team/status/123456789?s=20",
  posting_text: "Hiring a backend engineer with TypeScript and PostgreSQL.",
  title: "Backend engineer",
  skills: ["TypeScript", "PostgreSQL"],
};

describe("external posting validation", () => {
  it("publishes a serializable MCP input schema without transform pipelines", () => {
    const schema = z.toJSONSchema(externalPostingInputSchema);
    expect(schema.type).toBe("object");
    expect(schema.properties?.role_key).toMatchObject({ type: "string", maxLength: 100 });
  });

  it("canonicalizes Twitter aliases and deterministic role identity", () => {
    const first = externalPostingSchema.parse(input);
    const again = externalPostingSchema.parse({ ...input, role_key: "backend-engineer", source_url: "https://mobile.x.com/team/status/123456789/" });
    expect(first.source_url).toBe("https://x.com/i/web/status/123456789");
    expect(externalPostingId(first)).toBe("123456789:backend-engineer");
    expect(externalPostingId(first)).toBe(externalPostingId(again));
    expect(externalPostingId(externalPostingSchema.parse({ ...input, role_key: "designer" }))).not.toBe(externalPostingId(first));
  });

  it.each([
    { post_id: "123456788" },
    { post_id: "00123456789" },
    { source_url: "https://x.com.evil.example/team/status/123456789" },
    { source_url: "http://x.com/team/status/123456789" },
    { source_url: "https://user:password@x.com/team/status/123456789" },
    { source_url: "https://x.com/team/status/123456789/photo/1" },
    { role_key: "" },
    { posting_text: " " },
    { title: "a".repeat(501) },
    { posting_text: "a".repeat(100_001) },
    { targets: Array.from({ length: 21 }, () => ({ kind: "email", address: "jobs@example.com" })) },
    { skills: ["a".repeat(101)] },
    { posted_at: "not a date" },
  ])("rejects mismatched, unsafe or unbounded input %j", (change) => {
    expect(externalPostingSchema.safeParse({ ...input, ...change }).success).toBe(false);
  });

  it("retains distinct manual destinations, never replacing the source permalink", () => {
    const parsed = externalPostingSchema.parse({ ...input, targets: [
      { kind: "form", url: "https://forms.gle/abc" },
      { kind: "careers", url: "https://company.example/careers" },
      { kind: "email", address: "jobs@example.com" },
      { kind: "dm", url: "https://x.com/team" },
    ] });
    expect(parsed.targets).toHaveLength(4);
    expect(parsed.source_url).toBe("https://x.com/i/web/status/123456789");
    expect(canonicalXSourceUrl(parsed.source_url, parsed.post_id)).toBe(parsed.source_url);
  });

  it.each(["javascript:alert(1)", "file:///etc/passwd", "https://localhost/", "https://127.0.0.1/", "http://10.0.0.1/", "https://169.254.169.254/", "https://[::1]/", "https://user:password@example.com/", "https://example.com:8080/"])("rejects unsafe destination %s", (url) => {
    expect(safeOpportunityUrl(url)).toBeNull();
    expect(externalPostingSchema.safeParse({ ...input, targets: [{ kind: "form", url }] }).success).toBe(false);
  });

  it("rejects email header injection and unsupported destination kinds", () => {
    expect(externalPostingSchema.safeParse({ ...input, targets: [{ kind: "email", address: "jobs@example.com\r\nBcc: other@example.com" }] }).success).toBe(false);
    expect(externalPostingSchema.safeParse({ ...input, targets: [{ kind: "submit", url: "https://example.com" }] }).success).toBe(false);
  });
});

describe("conservative profile skill categorization", () => {
  it("uses actual profile skills with evidence, not caller skill claims", () => {
    expect(categorizeOpportunity(input, ["TypeScript", "PostgreSQL", "Rust"])).toEqual({ category: "relevant", matchedSkills: ["TypeScript", "PostgreSQL"] });
    const claimed = externalPostingSchema.parse({ ...input, skills: ["Rust", "Go"] });
    expect(categorizeOpportunity(claimed, ["Rust", "Go"])).toEqual({ category: "other", matchedSkills: [] });
    expect(categorizeOpportunity(input, [])).toEqual({ category: "other", matchedSkills: [] });
  });

  it("keeps a single match possible and does not infer synonyms or substrings", () => {
    expect(categorizeOpportunity(input, ["TypeScript", "Java", "SQL"])).toEqual({ category: "possible", matchedSkills: ["TypeScript"] });
    expect(categorizeOpportunity({ title: "Developer", posting_text: "Django and JavaScript", skills: ["Go", "Java", "JS"] }, ["Go", "Java", "JS"])).toEqual({ category: "other", matchedSkills: [] });
  });

  it("handles punctuation, case and duplicate profile names without invented matches", () => {
    expect(categorizeOpportunity({ title: "Developer", posting_text: "C++, .NET and typescript.", skills: ["C++", ".NET", "TypeScript"] }, ["C++", ".NET", "TypeScript", "typescript"])).toEqual({ category: "relevant", matchedSkills: ["C++", ".NET", "TypeScript"] });
  });

  it("separates roles in a shared post and falls back to title-only without role hints", () => {
    const posting_text = "Frontend: React and TypeScript. Backend: Go and PostgreSQL.";
    const profile = ["React", "TypeScript", "PostgreSQL"];
    expect(categorizeOpportunity({ title: "Frontend engineer", posting_text, skills: ["React", "TypeScript"] }, profile)).toEqual({ category: "relevant", matchedSkills: ["React", "TypeScript"] });
    expect(categorizeOpportunity({ title: "Backend engineer", posting_text, skills: ["Go", "PostgreSQL"] }, profile)).toEqual({ category: "possible", matchedSkills: ["PostgreSQL"] });
    expect(categorizeOpportunity({ title: "Backend engineer", posting_text }, profile)).toEqual({ category: "other", matchedSkills: [] });
    expect(categorizeOpportunity({ title: "React engineer", posting_text }, profile)).toEqual({ category: "possible", matchedSkills: ["React"] });
    expect(categorizeOpportunity({ title: "Backend engineer", posting_text, skills: [] }, profile)).toEqual({ category: "other", matchedSkills: [] });
  });
});

describe("opportunity metadata", () => {
  it("requires versioned manual metadata and a matching canonical permalink", () => {
    const metadata = { version: 1, postId: input.post_id, roleKey: "backend-engineer", sourceUrl: "https://x.com/i/web/status/123456789", author: "Team", capturedAt: "2026-10-29T12:00:00.000Z", category: "possible", matchedSkills: ["TypeScript"], targets: [], submissionMode: "manual" };
    expect(parseOpportunityMetadata(metadata)).toEqual(metadata);
    expect(parseOpportunityMetadata({ ...metadata, submissionMode: "automatic" })).toBeNull();
    expect(parseOpportunityMetadata({ ...metadata, postId: "555" })).toBeNull();
    expect(parseOpportunityMetadata({ ...metadata, version: 2 })).toBeNull();
    expect(parseOpportunityMetadata(null)).toBeNull();
  });
});
