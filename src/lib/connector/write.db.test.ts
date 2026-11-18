import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { demoProfile } from "@/lib/demo-profile";
import { createApplicationFromDocuments } from "@/lib/application-create";
import { extractedSchema, matchSchema, unitsSchema } from "@/lib/application-data";
import { saveSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase } from "@/test/db";

import { seedBuiltIns } from "../../../prisma/seed/built-ins";

import { saveWrittenApplication, type WrittenApplication } from "./write";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/profile-data", async () => {
  const { demoProfile } = await import("@/lib/demo-profile");
  return { loadProfile: async () => demoProfile() };
});
// Trimming renders PDFs; here nothing needs cutting.
vi.mock("@/lib/page-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/page-limit")>()),
  fitResumeToPages: vi.fn(async () => ({ trimmed: [], fits: true })),
}));

const prisma = () => db.client!;
const profile = demoProfile();
const role = profile.experience[0];

const written = (overrides: Partial<WrittenApplication> = {}): WrittenApplication => ({
  posting: "Senior Product Designer at Acme, Berlin. Figma, design systems, 5+ years.",
  postingUrl: "https://jobs.example/acme-design",
  postingId: null,
  details: { company: "Acme", role: "Senior Product Designer", location: "Berlin", mode: "Hybrid", salary: "", deadline: null, language: "English" },
  resume: {
    summary: "Designer who ships calm, clear products.",
    roles: [
      { id: role.id, bullets: ["Led the redesign of the payments flow"] },
      { id: "made-up", bullets: ["Invented role"] },
    ],
    projects: [],
    skills: [profile.skills[0].name, "Not a skill of theirs"],
    education: [],
  },
  letter: {
    recipient: "Acme · Hiring team\nBerlin",
    greeting: "Dear Acme team,",
    paragraphs: [
      { label: "Why Acme", text: "Dear Acme team,\nI'd like to help Acme design its product." },
      { label: "", text: "Let's talk.\nWarm regards,\nJane" },
    ],
    sign_off: "",
  },
  match: [{ requirement: "Design systems", result: "gap", note: "Not in the profile" }],
  note: "",
  ...overrides,
});

beforeEach(async () => {
  await resetDatabase(prisma());
  await seedBuiltIns(prisma());
  await saveSettings({ strict: false });
});
afterAll(() => prisma().$disconnect());

describe("an application written through an MCP client (#221)", () => {
  it("is saved as a Draft with its resume and cover letter, by the profile's own ids", async () => {
    const { applicationId } = await saveWrittenApplication(written());
    const application = await prisma().application.findUniqueOrThrow({
      where: { id: applicationId },
      include: { documents: { select: { kind: true, units: true, writtenWith: true } } },
    });
    expect(application).toMatchObject({ status: "DRAFT", company: "Acme", role: "Senior Product Designer", location: "Berlin", postingUrl: "https://jobs.example/acme-design" });

    const resume = application.documents.find((document) => document.kind === "RESUME")!;
    const units = resume.units as { id: string; text: string }[];
    expect(units.find((unit) => unit.id === `experience:${role.id}`)?.text).toBe("Led the redesign of the payments flow");
    // Only the profile's own roles and skills, and its publications word for word.
    expect(units.some((unit) => unit.id === "experience:made-up")).toBe(false);
    expect(units.find((unit) => unit.id === "skills")?.text).toBe(profile.skills[0].name);
    const shown = profile.publications.filter((entry) => entry.onResumes);
    expect(units.filter((unit) => unit.id.startsWith("publication:")).map((unit) => unit.text)).toEqual(shown.map((entry) => entry.citation));

    const letter = application.documents.find((document) => document.kind === "COVER_LETTER")!.units as { id: string; text: string }[];
    expect(letter.find((unit) => unit.id === "greeting")?.text).toBe("Dear Acme team,");
    // The greeting and sign-off belong to the frame, not the paragraphs.
    expect(letter.find((unit) => unit.id === "paragraph:1")?.text).toBe("I'd like to help Acme design its product.");
    expect(letter.find((unit) => unit.id === "paragraph:2")?.text).toBe("Let's talk.");
    expect(letter.some((unit) => unit.id === "sender")).toBe(true);
  });

  it("marks names and numbers the profile and posting don't back when Never invent experience is on", async () => {
    await saveSettings({ strict: true });
    const { unverified } = await saveWrittenApplication(written({ resume: { ...written().resume, summary: "Led 40 engineers at Google." } }));
    expect(unverified.find((entry) => entry.part === "Summary")?.items.join(" ")).toMatch(/Google|40/);
  });

  it("shows the posting from Find jobs as applied for", async () => {
    const posting = await prisma().posting.create({ data: { source: "JSEARCH", externalId: "acme-1", title: "Designer", company: "Acme", url: "https://jobs.example/acme-design" } });
    const { applicationId } = await saveWrittenApplication(written({ postingId: posting.id }));
    expect((await prisma().posting.findUniqueOrThrow({ where: { id: posting.id } })).applicationId).toBe(applicationId);
  });

  it("returns one application for concurrent saves of a posting, preserving later human edits", async () => {
    const posting = await prisma().posting.create({
      data: { source: "X", externalId: "123:product-designer", title: "Product Designer", company: "Acme", description: "Acme is hiring a product designer." },
    });
    const input = written({ postingId: posting.id });
    const before = await prisma().application.count();
    const results = await Promise.all([saveWrittenApplication(input), saveWrittenApplication(input), saveWrittenApplication(input)]);
    const id = results[0].applicationId;
    expect(results.map((result) => result.applicationId)).toEqual([id, id, id]);
    expect(await prisma().application.count()).toBe(before + 1);
    const application = await prisma().application.findUniqueOrThrow({ where: { id }, include: { documents: true, messages: true } });
    const resume = application.documents.find((document) => document.kind === "RESUME")!;
    const editedUnits = [{ id: "summary", label: "Summary", text: "Human-reviewed summary." }];
    await prisma().document.update({ where: { id: resume.id }, data: { units: editedUnits } });
    await prisma().application.update({ where: { id }, data: { title: "Reviewed title", status: "INTERVIEW" } });
    expect((await saveWrittenApplication(written({ postingId: posting.id, details: { ...input.details, company: "Overwrite attempt" }, note: "Do not add a new fact" }))).applicationId).toBe(id);
    expect(await prisma().application.findUniqueOrThrow({ where: { id } })).toMatchObject({ title: "Reviewed title", company: "Acme", status: "INTERVIEW" });
    expect((await prisma().document.findUniqueOrThrow({ where: { id: resume.id } })).units).toEqual(editedUnits);
    expect(await prisma().chatMessage.count({ where: { applicationId: id } })).toBe(application.messages.length);
    expect(await prisma().fact.count({ where: { applicationId: id } })).toBe(0);
    expect(await prisma().application.count()).toBe(before + 1);
  });

  it("reattaches a UI creation attempt to the application already saved by a connector", async () => {
    const posting = await prisma().posting.create({ data: { source: "X", externalId: "456:designer" } });
    const input = written({ postingId: posting.id });
    const saved = await saveWrittenApplication(input);
    const application = await prisma().application.findUniqueOrThrow({ where: { id: saved.applicationId }, include: { documents: true } });
    await prisma().job.createMany({ data: [
      { id: "claim-read", type: "read-posting", input: {} },
      { id: "claim-write", type: "write-documents", input: {} },
    ] });
    const id = await createApplicationFromDocuments({
      reading: { posting: input.posting, extracted: extractedSchema.parse(application.extracted), extractedWith: "test", matchedWith: "test" },
      documents: {
        resume: unitsSchema.parse(application.documents.find((document) => document.kind === "RESUME")!.units),
        letter: unitsSchema.parse(application.documents.find((document) => document.kind === "COVER_LETTER")!.units),
        resumeWith: "test", letterWith: "test",
      },
      match: matchSchema.parse(application.match),
      details: { title: "Should not replace", company: "Acme", role: "Designer", location: "", mode: "", salary: "", deadline: "" },
      postingUrl: input.postingUrl, tone: application.tone, note: "",
      claim: { kind: "manual", postingId: posting.id, readJobId: "claim-read", writeJobId: "claim-write" },
    });
    expect(id).toBe(saved.applicationId);
    expect(await prisma().application.count()).toBe(1);
    expect((await prisma().application.findUniqueOrThrow({ where: { id } })).title).not.toBe("Should not replace");
    expect((await prisma().job.findUniqueOrThrow({ where: { id: "claim-write" } })).applicationId).toBe(id);
  });
});
