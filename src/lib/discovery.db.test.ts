import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import type { DiscoveredOpportunity } from "@/lib/discovery";
import { buildExport } from "@/lib/data-export";
import { importExport, parseExport } from "@/lib/data-import";
import { dismissExternalOpportunity, saveDiscoveredOpportunity } from "@/lib/opportunities-data";
import { parseOpportunityMetadata } from "@/lib/opportunities";
import { resetDatabase } from "@/test/db";

const db = vi.hoisted(() => ({ client: undefined as PrismaClient | undefined }));
vi.mock("@/lib/prisma", async () => {
  // Hoisted mocks run before static imports; load the isolated test client here.
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32) } }));
const prisma = () => db.client!;
const record: DiscoveredOpportunity = {
  source: "greenhouse", externalId: "https://job-boards.greenhouse.io/river/jobs/123",
  sourceUrl: "https://job-boards.greenhouse.io/river/jobs/123?utm_source=search",
  text: "Backend Engineer — indexed excerpt only.", title: "Backend Engineer", author: "job-boards.greenhouse.io",
  evidenceKind: "search-result", targets: [{ kind: "careers", url: "https://example.com/apply/123" }],
};
beforeEach(() => resetDatabase(prisma()));
afterAll(() => prisma().$disconnect());

describe("multi-source opportunity identities", () => {
  it("deduplicates the same canonical role across discovery channels without replacing evidence or dismissal", async () => {
    const first = await saveDiscoveredOpportunity(record, "Backend Engineer", "River");
    await dismissExternalOpportunity(first.postingId);
    const before = await prisma().posting.findUniqueOrThrow({ where: { id: first.postingId } });
    const repeated = await saveDiscoveredOpportunity({ ...record, source: "careers", externalId: "another-channel-id", sourceUrl: record.sourceUrl.replace("search", "other"), text: "Replacement excerpt" }, "Backend Engineer", "Changed company");
    expect(repeated).toEqual({ postingId: first.postingId, dismissed: true });
    expect(await prisma().posting.findUniqueOrThrow({ where: { id: first.postingId } })).toEqual(before);
    expect(before.complete).toBe(false);
    expect(parseOpportunityMetadata(before.opportunity)).toMatchObject({ version: 2, source: "greenhouse", evidenceKind: "search-result", targets: record.targets });
    expect(await prisma().application.count()).toBe(0);
  });

  it("keeps distinct roles from one page separate and makes simultaneous retries idempotent", async () => {
    const [backend, designer, retry] = await Promise.all([
      saveDiscoveredOpportunity(record, "Backend Engineer"),
      saveDiscoveredOpportunity(record, "Product Designer"),
      saveDiscoveredOpportunity(record, "Backend Engineer"),
    ]);
    expect(retry.postingId).toBe(backend.postingId);
    expect(designer.postingId).not.toBe(backend.postingId);
    expect(await prisma().posting.count()).toBe(2);
    expect(await prisma().application.count()).toBe(0);
  });

  it("roundtrips source identity and dismissed canonical dedupe through backup restore", async () => {
    const first = await saveDiscoveredOpportunity(record, "Backend Engineer");
    await dismissExternalOpportunity(first.postingId);
    const before = await prisma().posting.findUniqueOrThrow({ where: { id: first.postingId } });
    const exported = parseExport(JSON.stringify(await buildExport(prisma())));
    if (!exported.ok) throw new Error(exported.error);
    await importExport(prisma(), exported.data);
    expect(await prisma().posting.findUniqueOrThrow({ where: { id: first.postingId } })).toEqual(before);
    expect(await saveDiscoveredOpportunity(record, "Backend Engineer")).toEqual({ postingId: first.postingId, dismissed: true });
    expect(await prisma().posting.count()).toBe(1);
  });
});
