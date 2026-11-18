import { revalidatePath } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getSession } from "@/lib/auth/session";
import { dismissExternalOpportunity, setOpportunityCategory } from "@/lib/opportunities-data";

import { changeOpportunityCategory, dismissOpportunity } from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/opportunities-data", () => ({
  setOpportunityCategory: vi.fn(async () => {}),
  dismissExternalOpportunity: vi.fn(async () => {}),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSession).mockResolvedValue({ persistent: false, issuedAt: new Date(), expiresAt: new Date(Date.now() + 60_000) });
});

describe("opportunity actions", () => {
  it("requires a session before editing or dismissing an opportunity", async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    expect(await changeOpportunityCategory({ id: "posting-1", category: "other" })).toMatchObject({ ok: false });
    expect(await dismissOpportunity({ id: "posting-1" })).toMatchObject({ ok: false });
    expect(setOpportunityCategory).not.toHaveBeenCalled();
    expect(dismissExternalOpportunity).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("validates categories and IDs before mutation", async () => {
    expect(await changeOpportunityCategory({ id: "posting-1", category: "sent" as never })).toMatchObject({ ok: false });
    expect(await dismissOpportunity({ id: "" })).toMatchObject({ ok: false });
    expect(setOpportunityCategory).not.toHaveBeenCalled();
    expect(dismissExternalOpportunity).not.toHaveBeenCalled();
  });

  it("saves a category and invalidates the shortlist and application details", async () => {
    expect(await changeOpportunityCategory({ id: "posting-1", category: "possible" })).toMatchObject({ ok: true, toast: "Category saved." });
    expect(setOpportunityCategory).toHaveBeenCalledWith("posting-1", "possible");
    expect(revalidatePath).toHaveBeenCalledWith("/jobs/opportunities");
    expect(revalidatePath).toHaveBeenCalledWith("/applications/[id]", "page");
  });

  it("dismisses without deleting the posting or its application", async () => {
    expect(await dismissOpportunity({ id: "posting-1" })).toMatchObject({ ok: true, toast: "Opportunity dismissed." });
    expect(dismissExternalOpportunity).toHaveBeenCalledWith("posting-1");
    expect(revalidatePath).toHaveBeenCalledWith("/jobs/opportunities");
  });
});
