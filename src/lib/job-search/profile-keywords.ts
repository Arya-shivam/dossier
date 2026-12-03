/**
 * Pure helpers to derive job-search keywords from a user's Profile skills,
 * experience role, headline, or uploaded Base Resume PDF text when the user
 * leaves the Keywords box blank on Find jobs.
 */

export type ProfileKeywordSource = "profile-skills" | "resume-skills" | "profile-role" | "none";

export type DerivedProfileKeywords = {
  query: string;
  skills: string[];
  source: ProfileKeywordSource;
};

const MAX_QUERY_LENGTH = 120;
const MAX_SKILLS_WITH_ROLE = 3;
const MAX_SKILLS_ONLY = 4;
const MAX_EXTRACTED_SKILLS = 12;

const SKILLS_HEADING = /^(?:technical\s+|core\s+|key\s+|relevant\s+)?(?:skills|technologies|tech\s+stack|competencies|tools\s*(?:&|and)\s*technologies)\s*:?\s*(.*)$/i;
const NEXT_SECTION_HEADING = /^(?:experience|work\s+experience|employment|education|projects|selected\s+projects|summary|profile|about|certifications|awards|honors|publications|languages|interests|references|leadership)\s*:?$/i;
const CATEGORY_PREFIX = /^[A-Za-z][A-Za-z0-9 &/+-]{1,28}:\s*/;

function cleanToken(raw: string): string {
  return raw
    .replace(/^[-–—•·*▪▸►]+\s*/, "")
    .replace(/\s+/g, " ")
    .replace(/[.,;:]+$/, "")
    .trim();
}

function dedupeSkills(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of items) {
    const cleaned = cleanToken(raw);
    if (cleaned.length < 2 || cleaned.length > 40) continue;
    // Ignore sentence-like fragments (> 4 words) that aren't concise skill tags.
    if (cleaned.split(" ").length > 4) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= MAX_EXTRACTED_SKILLS) break;
  }
  return result;
}

/**
 * Extracts concise skill tokens from plain resume text (e.g. from an uploaded
 * Base Resume PDF when Profile skills have not been populated yet).
 */
export function extractSkillsFromResumeText(text: string): string[] {
  if (!text.trim()) return [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n").map((line) => line.trim());
  const collected: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const headingMatch = lines[i].match(SKILLS_HEADING);
    if (!headingMatch) continue;

    const inlineRemainder = headingMatch[1]?.trim() ?? "";
    const sectionLines: string[] = inlineRemainder ? [inlineRemainder] : [];

    for (let j = i + 1; j < lines.length && sectionLines.length < 8; j++) {
      const line = lines[j];
      if (!line) {
        if (sectionLines.length > 0) break;
        continue;
      }
      if (NEXT_SECTION_HEADING.test(line)) break;
      sectionLines.push(line);
    }

    for (const line of sectionLines) {
      const withoutCategory = line.replace(CATEGORY_PREFIX, "");
      const parts = withoutCategory.split(/[,|•·;▪▸►]+/);
      for (const part of parts) {
        collected.push(part);
      }
    }
    if (collected.length > 0) break;
  }

  return dedupeSkills(collected);
}

function clampQuery(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= MAX_QUERY_LENGTH) return normalized;
  const cut = normalized.slice(0, MAX_QUERY_LENGTH);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trim();
}

function conciseHeadline(headline: string | null | undefined): string {
  const firstClause = (headline ?? "").split(/[|·—–]/)[0] ?? "";
  return clampQuery(firstClause).slice(0, 80).trim();
}

/**
 * Builds a concise, high-signal job-search keyword string from the user's
 * Profile skills (or extracted Base Resume PDF skills), optionally anchored
 * with their latest role title.
 */
export function buildProfileJobKeywords(input: {
  role?: string | null;
  headline?: string | null;
  skills?: readonly string[];
  resumeText?: string | null;
}): DerivedProfileKeywords {
  const profileSkills = dedupeSkills(input.skills ?? []);
  const resumeSkills = profileSkills.length === 0 && input.resumeText ? extractSkillsFromResumeText(input.resumeText) : [];
  const skills = profileSkills.length > 0 ? profileSkills : resumeSkills;
  const role = cleanToken(input.role ?? "").slice(0, 60).trim();
  const headline = conciseHeadline(input.headline);

  if (skills.length > 0) {
    const source: ProfileKeywordSource = profileSkills.length > 0 ? "profile-skills" : "resume-skills";
    if (role) {
      const roleLower = role.toLowerCase();
      const nonRedundant = skills.filter((skill) => !roleLower.includes(skill.toLowerCase())).slice(0, MAX_SKILLS_WITH_ROLE);
      const query = clampQuery([role, ...nonRedundant].join(" "));
      return { query, skills, source };
    }
    return {
      query: clampQuery(skills.slice(0, MAX_SKILLS_ONLY).join(" ")),
      skills,
      source,
    };
  }

  if (role) {
    return { query: clampQuery(role), skills: [], source: "profile-role" };
  }

  if (headline) {
    return { query: headline, skills: [], source: "profile-role" };
  }

  return { query: "", skills: [], source: "none" };
}
