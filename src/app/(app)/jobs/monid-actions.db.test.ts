import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import { dismissExternalOpportunity, saveExternalPosting } from "@/lib/opportunities-data";
import { resetDatabase } from "@/test/db";

import { getMonidQuote, runMonidSearch, saveMonidOpportunity } from "./monid-actions";

const db = vi.hoisted(() => ({ client: undefined as PrismaClient | undefined }));
const provider = vi.hoisted(() => ({ selected: true, search: vi.fn(), quote: vi.fn() }));
vi.mock("@/lib/prisma", async () => {
  // The hoisted mock factory runs before static imports initialize the test client.
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => ({ persistent: false, issuedAt: new Date(), expiresAt: new Date(Date.now() + 60_000) }),
}));
vi.mock("@/lib/job-search/config", () => ({ loadJobSearchConfig: async () => ({ monidSelected: provider.selected }) }));
vi.mock("@/lib/monid-jobs", () => ({ searchMonidJobs: provider.search, quoteMonidJobs: provider.quote }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const prisma = () => db.client!;

const post = {
  source: "x" as const,
  externalId: "123456789",
  evidenceKind: "post" as const,
  sourceUrl: "https://x.com/i/web/status/123456789",
  text: "Hiring backend engineers. Apply at https://forms.gle/team",
  author: "@team",
};
const imported = {
  post_id: post.externalId,
  role_key: "legacy-backend",
  source_url: post.sourceUrl,
  posting_text: "Original imported evidence",
  title: "Backend engineer",
  author: post.author,
};

beforeEach(async () => {
  await resetDatabase(prisma());
  provider.selected = true;
  provider.search.mockReset();
  provider.quote.mockReset();
});
afterAll(() => prisma().$disconnect());

describe("Monid manual discovery actions", () => {
  it("blocks paid discovery when Monid is no longer selected", async () => {
    provider.selected = false;
    expect(await runMonidSearch({ query: "backend hiring", sources: ["x"], approvedQuoteUsd: 0.0011 })).toMatchObject({ ok: false });
    expect(provider.search).not.toHaveBeenCalled();
  });

  it("returns free current quotes with a daily planning estimate and no paid run", async () => {
    provider.quote.mockResolvedValue({ runs: [{ source: "linkedin", quotedCostUsd: 0.011 }], quotedCostUsd: 0.011, ready: true });
    expect(await getMonidQuote({ query: "backend hiring", location: "London", sources: ["linkedin"], runsPerDay: 5 })).toMatchObject({
      ok: true, data: { ready: true, quotedCostUsd: 0.011, runsPerDay: 5, dailyCostUsd: 0.055 },
    });
    expect(provider.search).not.toHaveBeenCalled();
  });


  it("rejects a paid request without approval or without channels", async () => {
    expect(await runMonidSearch({ query: "engineer", sources: ["x"] } as Parameters<typeof runMonidSearch>[0])).toMatchObject({ ok: false });
    expect(await runMonidSearch({ query: "engineer", sources: [], approvedQuoteUsd: 0.01 })).toMatchObject({ ok: false });
    expect(provider.search).not.toHaveBeenCalled();
  });

  it("reuses an arbitrary legacy role key even when dismissed and preserves its tombstone", async () => {
    const first = await saveExternalPosting(imported);
    await dismissExternalOpportunity(first.postingId);
    const before = await prisma().posting.findUniqueOrThrow({ where: { id: first.postingId } });
    const repeated = await saveMonidOpportunity({ post, title: "  BACKEND   engineer  ", company: "Replacement company" });
    expect(repeated).toMatchObject({ ok: true, data: { postingId: first.postingId, dismissed: true } });
    expect(await prisma().posting.findUniqueOrThrow({ where: { id: first.postingId } })).toEqual(before);
    expect(await prisma().posting.count()).toBe(1);
    expect(await prisma().application.count()).toBe(0);
  });

  it("preserves application-linked first captures without creating another application", async () => {
    const first = await saveExternalPosting({ ...imported, role_key: "backend-engineer" });
    const application = await prisma().application.create({ data: { title: "Existing draft" } });
    await prisma().posting.update({ where: { id: first.postingId }, data: { applicationId: application.id } });
    const before = await prisma().posting.findUniqueOrThrow({ where: { id: first.postingId } });
    expect(await saveMonidOpportunity({ post, title: imported.title })).toMatchObject({ ok: true, data: { postingId: first.postingId } });
    expect(await prisma().posting.findUniqueOrThrow({ where: { id: first.postingId } })).toEqual(before);
    expect(await prisma().application.count()).toBe(1);
    expect(await prisma().posting.count()).toBe(1);
  });

  it("recognizes its hashed identity after reviewed title edits and dismissal", async () => {
    const first = await saveMonidOpportunity({ post, title: imported.title });
    if (!first.ok) throw new Error(first.error);
    await prisma().posting.update({ where: { id: first.data.postingId }, data: { title: "Reviewed backend title" } });
    await dismissExternalOpportunity(first.data.postingId);
    const before = await prisma().posting.findUniqueOrThrow({ where: { id: first.data.postingId } });
    expect(await saveMonidOpportunity({ post, title: imported.title })).toMatchObject({ ok: true, data: { postingId: first.data.postingId, dismissed: true } });
    expect(await prisma().posting.findUniqueOrThrow({ where: { id: first.data.postingId } })).toEqual(before);
    expect(await prisma().posting.count()).toBe(1);
  });

  it("rejects ambiguous matching legacy roles instead of choosing one or creating another", async () => {
    await saveExternalPosting(imported);
    await saveExternalPosting({ ...imported, role_key: "another-backend" });
    expect(await saveMonidOpportunity({ post, title: imported.title })).toMatchObject({ ok: false });
    expect(await prisma().posting.count()).toBe(2);
  });

  it("refuses to bypass post-only legacy identities or renamed legacy title slugs", async () => {
    const legacy = await prisma().posting.create({ data: { source: "X", externalId: post.externalId, title: imported.title } });
    expect(await saveMonidOpportunity({ post, title: imported.title })).toMatchObject({ ok: false });
    expect(await prisma().posting.count()).toBe(1);
    await prisma().posting.delete({ where: { id: legacy.id } });
    const first = await saveExternalPosting({ ...imported, role_key: "backend-engineer" });
    await prisma().posting.update({ where: { id: first.postingId }, data: { title: "Reviewed backend title" } });
    await dismissExternalOpportunity(first.postingId);
    expect(await saveMonidOpportunity({ post, title: imported.title })).toMatchObject({ ok: false });
    expect(await prisma().posting.count()).toBe(1);
  });

  it("keeps colliding title slugs separate and makes concurrent same-title saves idempotent", async () => {
    const saved = await Promise.all([
      saveMonidOpportunity({ post, title: "C++ developer" }),
      saveMonidOpportunity({ post, title: "C# developer" }),
      saveMonidOpportunity({ post, title: "C++ developer" }),
    ]);
    expect(saved.every((result) => result.ok)).toBe(true);
    expect(saved[0].ok && saved[2].ok && saved[0].data.postingId === saved[2].data.postingId).toBe(true);
    expect(saved[0].ok && saved[1].ok && saved[0].data.postingId !== saved[1].data.postingId).toBe(true);
    expect(await prisma().posting.count()).toBe(2);
    expect(await prisma().application.count()).toBe(0);
  });
});
