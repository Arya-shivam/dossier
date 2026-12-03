import { describe, expect, it } from "vitest";

import { BookmarkStatus, ColdEmailStatus } from "@/generated/prisma/enums";

import {
  extractBookmarkHiringLeads,
  extractEmailsFromText,
  inferCompanyFromLead,
  inferRecipientName,
  inferRoleFromText,
} from "./bookmark-leads";

describe("bookmark hiring leads extractor", () => {
  it("extracts standard and obfuscated email addresses while ignoring junk/placeholder emails", () => {
    expect(
      extractEmailsFromText(
        "We're hiring! Send your CV to Alex@AcmeAI.io, jobs [at] acmeai (dot) io, or founders(at)startup.dev. Ignore no-reply@acme.io and demo@example.com.",
      ),
    ).toEqual(["alex@acmeai.io", "jobs@acmeai.io", "founders@startup.dev"]);
  });

  it("infers company from custom domain or hiring text while skipping personal mail domains", () => {
    expect(inferCompanyFromLead({ email: "alex@linear.app", text: "Hiring backend engineers!" })).toBe("Linear");
    expect(inferCompanyFromLead({ email: "founder@gmail.com", text: "We are hiring at Orbital Labs for a founding engineer." })).toBe(
      "Orbital Labs",
    );
    expect(inferCompanyFromLead({ email: "me@gmail.com", text: "Send resume for remote role." })).toBe("");
  });

  it("infers role and clean recipient name from bookmark metadata", () => {
    expect(inferRoleFromText("Looking for a Founding Full-Stack Engineer to join us in SF.")).toBe("Founding Full-Stack Engineer");
    expect(inferRecipientName("Maya Patel 🚀 | CEO @ Acme", "@mayapatel")).toBe("Maya Patel");
  });

  it("filters to hiring bookmarks with emails and attaches existing cold outreach status", () => {
    const leads = extractBookmarkHiringLeads(
      [
        {
          id: "b1",
          tweetId: "1",
          authorHandle: "@alex",
          authorName: "Alex Chen | CTO",
          url: "https://x.com/alex/status/1",
          text: "We're hiring a Senior Backend Engineer (Go/Postgres). Email alex@hyperdb.dev with your GitHub!",
          category: "job",
          summary: "Hiring Senior Backend Engineer at HyperDB",
          actionHint: "Review hiring post & apply",
          status: BookmarkStatus.UNREAD,
          bookmarkedAt: new Date("2026-11-28T10:00:00Z"),
        },
        {
          id: "b2",
          tweetId: "2",
          authorHandle: "@dev",
          authorName: "Dev News",
          url: "https://x.com/dev/status/2",
          text: "Check out this cool Postgres indexing benchmark! Contact newsletter@pgweekly.io for sponsorship.",
          category: "article",
          summary: "Postgres indexing tips",
          actionHint: "Read technical post",
          status: BookmarkStatus.UNREAD,
          bookmarkedAt: new Date("2026-11-27T10:00:00Z"),
        },
        {
          id: "b3",
          tweetId: "3",
          authorHandle: "@recruiter",
          authorName: "Sam",
          url: "https://x.com/recruiter/status/3",
          text: "We're hiring AI engineers — apply on our careers page https://acme.io/careers",
          category: "job",
          summary: "Hiring AI engineers",
          actionHint: "Apply",
          status: BookmarkStatus.UNREAD,
          bookmarkedAt: new Date("2026-11-26T10:00:00Z"),
        },
      ],
      [
        {
          id: "c1",
          toEmail: "alex@hyperdb.dev",
          status: ColdEmailStatus.SENT,
          sentAt: new Date("2026-11-29T08:00:00Z"),
          repliedAt: null,
        },
      ],
    );

    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({
      bookmarkId: "b1",
      primaryEmail: "alex@hyperdb.dev",
      recipientName: "Alex Chen",
      company: "Hyperdb",
      role: "Senior Backend Engineer",
      outreach: { id: "c1", status: ColdEmailStatus.SENT },
    });
  });
});
