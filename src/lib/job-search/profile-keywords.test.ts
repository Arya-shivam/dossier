import { describe, expect, it } from "vitest";

import { buildProfileJobKeywords, extractSkillsFromResumeText } from "./profile-keywords";

describe("extractSkillsFromResumeText", () => {
  it("extracts skills from categorized resume PDF text and stops at the next section", () => {
    const text = [
      "Arya Shivam",
      "Software Engineer",
      "",
      "Technical Skills",
      "Languages: TypeScript, Python, Go",
      "Frameworks: Next.js • React • Node.js",
      "Databases: PostgreSQL | Redis",
      "",
      "Experience",
      "Senior Engineer at Acme Corp",
    ].join("\n");

    expect(extractSkillsFromResumeText(text)).toEqual([
      "TypeScript",
      "Python",
      "Go",
      "Next.js",
      "React",
      "Node.js",
      "PostgreSQL",
      "Redis",
    ]);
  });

  it("extracts inline skills written on the same line as the heading", () => {
    const text = "Skills: Rust, TypeScript, Docker, Kubernetes\n\nEducation\nB.Tech Computer Science";
    expect(extractSkillsFromResumeText(text)).toEqual(["Rust", "TypeScript", "Docker", "Kubernetes"]);
  });
});

describe("buildProfileJobKeywords", () => {
  it("combines latest role with top non-redundant profile skills", () => {
    const result = buildProfileJobKeywords({
      role: "Backend Engineer",
      skills: ["TypeScript", "Node.js", "PostgreSQL", "Docker", "Kubernetes"],
    });
    expect(result).toEqual({
      query: "Backend Engineer TypeScript Node.js PostgreSQL",
      skills: ["TypeScript", "Node.js", "PostgreSQL", "Docker", "Kubernetes"],
      source: "profile-skills",
    });
  });

  it("uses top 4 profile skills when no role is set", () => {
    const result = buildProfileJobKeywords({
      skills: ["TypeScript", "React", "Next.js", "PostgreSQL", "GraphQL"],
    });
    expect(result.query).toBe("TypeScript React Next.js PostgreSQL");
    expect(result.source).toBe("profile-skills");
  });

  it("falls back to skills extracted from uploaded resume text when profile skills are empty", () => {
    const result = buildProfileJobKeywords({
      skills: [],
      resumeText: "Skills\nPython, FastAPI, PostgreSQL, AWS\n\nExperience\nBuilt APIs",
    });
    expect(result.query).toBe("Python FastAPI PostgreSQL AWS");
    expect(result.source).toBe("resume-skills");
  });

  it("falls back to role or headline when no skills exist", () => {
    expect(buildProfileJobKeywords({ role: "Full-Stack Developer" })).toEqual({
      query: "Full-Stack Developer",
      skills: [],
      source: "profile-role",
    });
    expect(buildProfileJobKeywords({ headline: "Staff ML Engineer | LLMs & Systems" })).toEqual({
      query: "Staff ML Engineer",
      skills: [],
      source: "profile-role",
    });
    expect(buildProfileJobKeywords({})).toEqual({ query: "", skills: [], source: "none" });
  });
});
