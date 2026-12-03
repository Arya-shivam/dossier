import "server-only";

import { readUploadedBaseResumePdf } from "@/lib/base-resume-pdf";
import { latestRole } from "@/lib/job-search/search";
import { prisma } from "@/lib/prisma";
import { resumeText } from "@/lib/resume-text";

import { buildProfileJobKeywords, type DerivedProfileKeywords } from "./profile-keywords";

export type LoadedProfileJobKeywords = DerivedProfileKeywords & {
  city: string;
  country: string;
};

/**
 * Loads job-search fallback keywords from the user's Profile (`Skill`,
 * `Experience`, `ProfileField`) — falling back to reading skills directly
 * from an uploaded Base Resume PDF if Profile skills are empty.
 */
export async function loadProfileJobKeywords(): Promise<LoadedProfileJobKeywords> {
  const [skills, experience, fields] = await Promise.all([
    prisma.skill.findMany({ orderBy: [{ sort: "asc" }, { createdAt: "asc" }], select: { name: true }, take: 20 }),
    prisma.experience.findMany({
      select: { role: true, current: true, startYear: true, startMonth: true, endYear: true, endMonth: true },
    }),
    prisma.profileField.findMany({ where: { key: { in: ["headline", "city", "country"] } } }),
  ]);

  const field = (key: string) => fields.find((entry) => entry.key === key)?.value ?? "";
  let uploadedResumeText: string | null = null;
  if (skills.length === 0) {
    const uploaded = await readUploadedBaseResumePdf().catch(() => null);
    if (uploaded) {
      const extracted = await resumeText(uploaded.pdf).catch(() => null);
      if (extracted?.ok) uploadedResumeText = extracted.text;
    }
  }

  const derived = buildProfileJobKeywords({
    role: latestRole(experience),
    headline: field("headline"),
    skills: skills.map((skill) => skill.name),
    resumeText: uploadedResumeText,
  });

  return {
    ...derived,
    city: field("city"),
    country: field("country"),
  };
}
