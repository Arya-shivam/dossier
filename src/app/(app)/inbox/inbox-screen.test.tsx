import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { checkInbox, dismissEmail, linkEmail, markHandled } from "@/lib/google/actions";
import type { EmailView } from "@/lib/google/inbox-data";

import { InboxScreen } from "./inbox-screen";

vi.mock("@/lib/google/actions", () => ({
  checkInbox: vi.fn(async () => ({ ok: true, data: null })),
  dismissEmail: vi.fn(async () => ({ ok: true, data: null })),
  linkEmail: vi.fn(async () => ({ ok: true, data: null })),
  markHandled: vi.fn(async () => ({ ok: true, data: null })),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/inbox" }));
vi.mock("@/components/toast", () => ({ toast: vi.fn(), toastResult: (result: unknown) => result }));

const email = (extra: Partial<EmailView>): EmailView => ({
  id: "e1",
  threadId: "t1",
  direction: "INCOMING",
  fromName: "Anna Keller",
  fromAddress: "anna@northwind.example",
  subject: "Re: Application",
  body: "Could we talk?",
  sentAt: new Date("2026-10-17T13:02:00Z"),
  category: "job_reply",
  useful: true,
  kind: "INTERVIEW",
  summary: "Invites you to a call.",
  questions: [],
  suggestedStatus: null,
  confirmedAt: null,
  replyDraft: "",
  replyGaps: [],
  handled: false,
  read: true,
  application: { id: "nw", company: "Northwind", role: "Designer", status: "SENT" },
  ...extra,
});

const inbox = {
  waiting: [email({})],
  unmatched: [
    email({
      id: "e2",
      fromName: "Acme Bank",
      fromAddress: "alerts@acme-bank.example",
      subject: "Card receipt",
      summary: "Monthly statement ready.",
      category: "finance",
      application: null,
      kind: null,
      sentAt: new Date("2026-10-16T09:00:00Z"),
    }),
  ],
  updates: [
    email({
      id: "e3",
      fromName: "Zeta Labs",
      kind: "REJECTION",
      handled: true,
      summary: "Won't go ahead.",
      sentAt: new Date("2026-10-15T09:00:00Z"),
    }),
  ],
  noise: [
    email({
      id: "e4",
      fromName: "Promo Store",
      subject: "50% off sale",
      summary: "Seasonal discount email.",
      category: "noise",
      useful: false,
      application: null,
      kind: null,
      sentAt: new Date("2026-10-14T09:00:00Z"),
    }),
  ],
};

describe("InboxScreen", () => {
  it("shows category tags, filters, sorts, links on demand, and syncs with selected range", async () => {
    const user = userEvent.setup();
    render(
      <InboxScreen
        inbox={inbox}
        connected
        configured
        lastSync={new Date("2026-10-18T10:00:00Z")}
        problem={null}
        aiReady
        timeZone="UTC"
        applications={[{ id: "nw", label: "Northwind, Designer" }]}
      />,
    );

    expect(screen.getByText("Checked 18 Oct, 10:00")).toBeInTheDocument();
    const list = screen.getByRole("region", { name: "Emails" });
    expect(within(list).getByText("Invites you to a call.")).toBeInTheDocument();
    expect(within(list).getAllByText("Job / Application")).toHaveLength(2);
    expect(within(list).getByText("Interview")).toBeInTheDocument();
    expect(within(list).getByText("Finance")).toBeInTheDocument();
    // Noise is hidden in the default "All useful" tab
    expect(within(list).queryByText("Seasonal discount email.")).not.toBeInTheDocument();

    // Sort by Sender (A–Z): Acme Bank should appear before Anna Keller
    await user.selectOptions(screen.getByRole("combobox", { name: "Sort emails" }), "sender");
    const items = within(list).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("Acme Bank");
    expect(items[1]).toHaveTextContent("Anna Keller");

    // Filter by Finance & Security tab
    await user.click(screen.getByRole("tab", { name: /Finance & Security/i }));
    expect(within(list).getByText("Monthly statement ready.")).toBeInTheDocument();
    expect(within(list).queryByText("Invites you to a call.")).not.toBeInTheDocument();

    // Expand collapsible application linker and link to an application
    await user.click(within(list).getByRole("button", { name: /Link to app/i }));
    await user.selectOptions(within(list).getByRole("combobox", { name: "Link to application" }), "nw");
    await user.click(within(list).getByRole("button", { name: "Link" }));
    expect(linkEmail).toHaveBeenCalledWith({ emailId: "e2", applicationId: "nw" });

    // Mark done & hide actions
    await user.click(within(list).getByRole("button", { name: /Mark done/i }));
    expect(markHandled).toHaveBeenCalledWith({ emailId: "e2", handled: true });
    await user.click(within(list).getByRole("button", { name: /^Hide$/i }));
    expect(dismissEmail).toHaveBeenCalledWith({ emailId: "e2" });

    // Switch to Filtered noise tab to verify AI-filtered noise is inspectable
    await user.click(screen.getByRole("tab", { name: /Filtered noise/i }));
    expect(within(list).getByText("Seasonal discount email.")).toBeInTheDocument();

    // Pick a sync date range and click Check now
    await user.selectOptions(screen.getByRole("combobox", { name: "Inbox sync range" }), "30d");
    await user.click(screen.getByRole("button", { name: "Check now" }));
    expect(checkInbox).toHaveBeenCalledWith({ range: { preset: "30d" } });
  });

  it("points to Settings until Gmail is connected", () => {
    render(
      <InboxScreen
        inbox={{ waiting: [], unmatched: [], updates: [], noise: [] }}
        connected={false}
        configured={false}
        lastSync={null}
        problem={null}
        aiReady
        applications={[]}
      />,
    );
    expect(screen.getByRole("link", { name: "Set up Google" })).toHaveAttribute("href", "/settings?section=google");
    expect(screen.getByText("Nothing here yet.")).toBeInTheDocument();
  });
});
