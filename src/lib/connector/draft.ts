import "server-only";

import { z } from "zod";

import { createApplicationFromDocuments, type ApplicationDetails } from "@/lib/application-create";
import type { Extracted } from "@/lib/application-data";
import { readPostingJob } from "@/lib/jobs/read-posting";
import { defineJob } from "@/lib/jobs/runner";
import { writeDocumentsJob } from "@/lib/jobs/write-documents";
import { prisma } from "@/lib/prisma";
import { loadSettings } from "@/lib/settings-data";

// A draft application asked for through an MCP client (#221, draft_application),
// written by Dossier's own AI model: read the posting, write the resume and
// cover letter, and create a Draft application, the way New application does
// it, in one go. Nothing is sent.

/** The application's details from what was read, as New application fills them in. */
function detailsFrom(extracted: Extracted): ApplicationDetails {
  return {
    title: extracted.title ?? [extracted.role, extracted.company].filter(Boolean).join(" · "),
    company: extracted.company ?? "",
    role: extracted.role ?? "",
    location: extracted.location ?? "",
    mode: extracted.mode ?? "",
    salary: extracted.salary ?? "",
    deadline: extracted.deadline ?? "",
  };
}

export const connectorDraftJob = defineJob({
  type: "connector-draft",
  input: z.object({
    posting: z.string().trim().min(1).max(100_000),
    /** A checked http(s) link, or "". */
    postingUrl: z.string().max(2000),
    note: z.string().max(2000),
    /** The posting from Find jobs it came from, so it shows as applied for. */
    postingId: z.string().nullable(),
  }),
  result: z.object({ applicationId: z.string().min(1) }),
  async run({ posting, postingUrl, note, postingId }, context) {
    if (postingId) {
      const existing = await prisma.posting.findUnique({ where: { id: postingId }, select: { applicationId: true } });
      if (existing?.applicationId) {
        await prisma.job.update({ where: { id: context.id }, data: { applicationId: existing.applicationId } });
        return { applicationId: existing.applicationId };
      }
    }
    const reading = await readPostingJob.run({ posting }, context);
    const settings = await loadSettings();
    const documents = await writeDocumentsJob.run(
      { readJobId: context.id, posting, extracted: reading.extracted, match: reading.match, tone: settings.defaultTone, note },
      context,
    );
    const applicationId = await createApplicationFromDocuments({
      reading: { posting, ...reading },
      documents,
      match: reading.match,
      details: detailsFrom(reading.extracted),
      postingUrl,
      tone: settings.defaultTone,
      note,
      // Both saved postings and raw-paste jobs have atomic connector claims.
      claim: { kind: "connector", postingId, draftJobId: context.id },
    });
    return { applicationId };
  },
});
