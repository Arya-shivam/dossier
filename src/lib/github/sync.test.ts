import { describe, expect, it } from "vitest";

import { collectEventBranchesAndHeads, isCommitAttributedToAccount } from "./sync";

describe("GitHub sync branch discovery & cross-account attribution", () => {
  it("extracts branches and head SHAs from both PushEvent and CreateEvent within the lookback window", () => {
    const sinceIso = "2026-11-24T00:00:00.000Z";
    const { branchesByRepo, pushedHeadsByRepo } = collectEventBranchesAndHeads(
      [
        {
          type: "PushEvent",
          created_at: "2026-11-30T10:00:00Z",
          repo: { name: "HouseKraft/hk-backend" },
          payload: { ref: "refs/heads/poc/variant-engine", head: "ABCDEF123456" },
        },
        {
          type: "CreateEvent",
          created_at: "2026-11-29T10:00:00Z",
          repo: { name: "HouseKraft/hk-backend" },
          payload: { ref: "fix/freeform-plywood-sheet-pricing", ref_type: "branch" },
        },
        {
          type: "CreateEvent",
          created_at: "2026-11-29T10:00:00Z",
          repo: { name: "HouseKraft/hk-backend" },
          payload: { ref: "v1.2.3", ref_type: "tag" },
        },
        {
          type: "PushEvent",
          created_at: "2026-11-01T10:00:00Z",
          repo: { name: "HouseKraft/hk-backend" },
          payload: { ref: "refs/heads/stale-branch", head: "0000000" },
        },
      ],
      sinceIso,
    );

    expect([...(branchesByRepo.get("housekraft/hk-backend") ?? [])].sort()).toEqual([
      "fix/freeform-plywood-sheet-pricing",
      "poc/variant-engine",
    ]);
    expect([...(pushedHeadsByRepo.get("housekraft/hk-backend") ?? [])]).toEqual(["abcdef123456"]);
  });

  it("attributes commits across office pusher + personal git author while excluding teammates", () => {
    const baseOpts = {
      knownLogins: new Set(["iamaryahk", "arya-shivam"]),
      knownEmails: new Set(["aryashivam54@gmail.com"]),
      pushedHeads: new Set(["deadbeef1234"]),
      isOwnedByAccount: false,
    };

    // Commit pushed via office account but authored by personal GitHub handle
    expect(
      isCommitAttributedToAccount(
        {
          sha: "1111111",
          html_url: "https://github.com/HouseKraft/hk-backend/commit/1111111",
          author: { login: "Arya-shivam" },
          commit: { message: "feat: variant engine", author: { email: "aryashivam54@gmail.com" } },
        },
        baseOpts,
      ),
    ).toBe(true);

    // Commit matched directly by pushed head SHA even before login is learned
    expect(
      isCommitAttributedToAccount(
        {
          sha: "DEADBEEF1234",
          html_url: "https://github.com/HouseKraft/hk-backend/commit/DEADBEEF1234",
          author: { login: "other-personal-handle" },
          commit: { message: "fix: pricing", author: { email: "other@example.com" } },
        },
        { ...baseOpts, knownLogins: new Set(["iamaryahk"]), knownEmails: new Set() },
      ),
    ).toBe(true);

    // Teammate's commit on an org repo must NOT be attributed to this user
    expect(
      isCommitAttributedToAccount(
        {
          sha: "9999999",
          html_url: "https://github.com/HouseKraft/hk-backend/commit/9999999",
          author: { login: "teammate-dev" },
          committer: { login: "teammate-dev" },
          commit: { message: "chore: teammate work", author: { email: "teammate@housekraft.in" } },
        },
        baseOpts,
      ),
    ).toBe(false);
  });
});
