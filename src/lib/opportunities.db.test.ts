import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import { JOB_SOURCES } from "@/lib/job-search/search";
import { resetDatabase } from "@/test/db";

import { dismissExternalOpportunity, listExternalOpportunities, saveExternalPosting, setOpportunityCategory } from "./opportunities-data";
import { parseOpportunityMetadata } from "./opportunities";
import { countPostings, foundFromPosting, listPostings } from "./postings";

const db = vi.hoisted(() => ({ client: undefined as PrismaClient | undefined }));
vi.mock("@/lib/prisma", async () => {
  // Vitest hoists this factory before static imports initialize the test client module.
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
const prisma = () => db.client!;
const input = {
  post_id: "123456789",
  role_key: "backend-engineer",
  source_url: "https://twitter.com/team/status/123456789?s=20",
  posting_text: "Hiring a TypeScript and PostgreSQL engineer. Apply using the form.",
  title: "Backend engineer",
  company: "Team",
  location: "Remote",
  author: "@team",
  posted_at: "2026-10-28T12:00:00Z",
  skills: ["TypeScript", "PostgreSQL", "Rust"],
  targets: [{ kind: "form" as const, url: "https://forms.gle/team" }, { kind: "email" as const, address: "jobs@example.com" }],
};

beforeEach(() => resetDatabase(prisma()));
afterAll(() => prisma().$disconnect());

describe("manual external opportunity storage", () => {
  it("captures a full attributed snapshot and categorizes against the actual profile", async () => {
    await prisma().skill.createMany({ data: [{ name: "TypeScript" }, { name: "PostgreSQL" }, { name: "Rust" }] });
    const result = await saveExternalPosting(input);
    expect(result).toEqual({ postingId: expect.any(String), applicationId: null, category: "relevant", matchedSkills: ["PostgreSQL", "TypeScript"] });
    const row = await prisma().posting.findUniqueOrThrow({ where: { id: result.postingId } });
    expect(row).toMatchObject({ source: "X", externalId: "123456789:backend-engineer", title: input.title, company: input.company, place: input.location, description: input.posting_text, complete: true, savedAt: expect.any(Date), dismissedAt: null, url: "https://x.com/i/web/status/123456789" });
    expect(parseOpportunityMetadata(row.opportunity)).toMatchObject({ author: "@team", postId: input.post_id, roleKey: input.role_key, category: "relevant", targets: input.targets, submissionMode: "manual", capturedAt: expect.any(String) });
    expect(await listExternalOpportunities()).toEqual([{ id: row.id, title: row.title, company: row.company, place: row.place, description: row.description, applicationId: null, opportunity: row.opportunity }]);
    expect(await prisma().application.count()).toBe(0);
    expect(await prisma().job.count()).toBe(0);
  });

  it("deduplicates simultaneous imports but keeps separate roles from one post", async () => {
    const results = await Promise.all(Array.from({ length: 4 }, () => saveExternalPosting(input)));
    expect(new Set(results.map((result) => result.postingId)).size).toBe(1);
    await saveExternalPosting({ ...input, role_key: "designer", title: "Designer" });
    expect(await prisma().posting.count()).toBe(2);
    const repeated = await saveExternalPosting({ ...input, role_key: " Backend Engineer ", source_url: "https://x.com/i/web/status/123456789" });
    expect(repeated.postingId).toBe(results[0].postingId);
  });

  it("categorizes separate roles in one source post using their own profile-backed hints", async () => {
    await prisma().skill.createMany({ data: [{ name: "React" }, { name: "TypeScript" }, { name: "PostgreSQL" }] });
    const posting_text = "Frontend: React and TypeScript. Backend: Go and PostgreSQL.";
    const frontend = await saveExternalPosting({ ...input, posting_text, role_key: "frontend", title: "Frontend engineer", skills: ["React", "TypeScript"] });
    const backend = await saveExternalPosting({ ...input, posting_text, role_key: "backend", title: "Backend engineer", skills: ["Go", "PostgreSQL"] });
    expect(frontend).toMatchObject({ category: "relevant", matchedSkills: ["React", "TypeScript"] });
    expect(backend).toMatchObject({ category: "possible", matchedSkills: ["PostgreSQL"] });
    expect(frontend.postingId).not.toBe(backend.postingId);
    expect(await prisma().posting.count()).toBe(2);
  });

  it("preserves category decisions, snapshot edits, application links and capture time on repeat", async () => {
    const first = await saveExternalPosting(input);
    const before = await prisma().posting.findUniqueOrThrow({ where: { id: first.postingId } });
    const application = await prisma().application.create({ data: { title: "Reviewed draft" } });
    await setOpportunityCategory(first.postingId, "relevant");
    await prisma().posting.update({ where: { id: first.postingId }, data: { title: "My edited title", description: "My edited snapshot", company: "Edited company", applicationId: application.id } });
    await prisma().skill.create({ data: { name: "Unrelated" } });
    expect(await saveExternalPosting({ ...input, title: "Replacement", posting_text: "Replacement", targets: [] })).toEqual({ postingId: first.postingId, applicationId: application.id, category: "relevant", matchedSkills: [] });
    const after = await prisma().posting.findUniqueOrThrow({ where: { id: first.postingId } });
    expect(after).toMatchObject({ title: "My edited title", description: "My edited snapshot", company: "Edited company", savedAt: before.savedAt });
    expect(parseOpportunityMetadata(after.opportunity)).toMatchObject({ capturedAt: parseOpportunityMetadata(before.opportunity)!.capturedAt, category: "relevant", targets: input.targets });
  });

  it("keeps dismissal tombstones through later imports and category changes", async () => {
    const first = await saveExternalPosting(input);
    await dismissExternalOpportunity(first.postingId);
    const dismissed = await prisma().posting.findUniqueOrThrow({ where: { id: first.postingId } });
    await setOpportunityCategory(first.postingId, "possible");
    expect((await saveExternalPosting(input)).category).toBe("possible");
    expect(await listExternalOpportunities()).toEqual([]);
    expect(await prisma().posting.findUniqueOrThrow({ where: { id: first.postingId } })).toMatchObject({ savedAt: null, dismissedAt: dismissed.dismissedAt });
    expect(await prisma().posting.count()).toBe(1);
  });

  it("never exposes import-only X to built-in search or its Saved counts", async () => {
    const result = await saveExternalPosting(input);
    const row = await prisma().posting.findUniqueOrThrow({ where: { id: result.postingId } });
    expect(JOB_SOURCES).not.toContain("X");
    expect(() => foundFromPosting(row)).toThrow("not search results");
    expect(await listPostings("saved")).toEqual([]);
    expect(await countPostings()).toEqual({ saved: 0, dismissed: 0 });
    await dismissExternalOpportunity(row.id);
    expect(await listPostings("dismissed")).toEqual([]);
    expect(await countPostings()).toEqual({ saved: 0, dismissed: 0 });
  });

  it("rejects invalid imports and does not mutate other sources", async () => {
    await expect(saveExternalPosting({ ...input, post_id: "999" })).rejects.toThrow();
    expect(await prisma().posting.count()).toBe(0);
    const row = await prisma().posting.create({ data: { source: "JSEARCH", externalId: "job-1" } });
    await expect(setOpportunityCategory(row.id, "relevant")).rejects.toThrow("no longer");
    await expect(dismissExternalOpportunity(row.id)).rejects.toThrow();
    expect(await prisma().posting.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ dismissedAt: null, opportunity: null });
  });
});
