import { describe, expect, it } from "vitest";

import { resolveSyncWindow, syncRangeSchema } from "./sync-range";

const NOW = new Date("2026-12-01T12:00:00.000Z");

describe("resolveSyncWindow", () => {
  it("falls back to defaultDays with isExplicit=false when omitted", () => {
    const win = resolveSyncWindow(undefined, { defaultDays: 7, now: NOW });
    expect(win.isExplicit).toBe(false);
    expect(win.days).toBe(7);
    expect(win.sinceDay).toBe("2026-11-24");
    expect(win.untilDay).toBe("2026-12-01");
    expect(win.gmailQuery).toBe("newer_than:7d");
    expect(win.spamQuery).toBe("in:spam newer_than:7d");
    expect(win.label).toBe("last 7 days");
  });

  it("resolves fixed presets with isExplicit=true", () => {
    const win = resolveSyncWindow({ preset: "30d" }, { defaultDays: 7, now: NOW });
    expect(win.isExplicit).toBe(true);
    expect(win.days).toBe(30);
    expect(win.gmailQuery).toBe("newer_than:30d");
    expect(win.spamQuery).toBe("in:spam newer_than:30d");
    expect(win.label).toBe("last 30 days");

    const oneDay = resolveSyncWindow({ preset: "1d" }, { defaultDays: 7, now: NOW });
    expect(oneDay.days).toBe(1);
    expect(oneDay.label).toBe("last 24h");
    expect(oneDay.gmailQuery).toBe("newer_than:1d");
  });

  it("resolves custom inclusive date ranges and emits exclusive Gmail before: (+1 day)", () => {
    const win = resolveSyncWindow(
      { preset: "custom", fromDate: "2026-11-10", toDate: "2026-11-20" },
      { defaultDays: 14, now: NOW },
    );
    expect(win.isExplicit).toBe(true);
    expect(win.hasUpperBound).toBe(true);
    expect(win.sinceDay).toBe("2026-11-10");
    expect(win.untilDay).toBe("2026-11-20");
    expect(win.gmailQuery).toBe("after:2026/11/10 before:2026/11/21");
    expect(win.spamQuery).toBe("in:spam after:2026/11/10 before:2026/11/21");
    expect(win.label).toBe("Nov 10 – Nov 20");
  });

  it("swaps reversed custom dates and clamps overly wide ranges to maxDays", () => {
    const swapped = resolveSyncWindow(
      { preset: "custom", fromDate: "2026-11-25", toDate: "2026-11-20" },
      { defaultDays: 7, now: NOW },
    );
    expect(swapped.sinceDay).toBe("2026-11-20");
    expect(swapped.untilDay).toBe("2026-11-25");

    const clamped = resolveSyncWindow(
      { preset: "custom", fromDate: "2025-01-01", toDate: "2026-12-01" },
      { defaultDays: 7, maxDays: 90, now: NOW },
    );
    expect(clamped.days).toBeLessThanOrEqual(90);
    expect(clamped.untilDay).toBe("2026-12-01");
  });

  it("validates syncRangeSchema safely", () => {
    expect(syncRangeSchema.safeParse({}).success).toBe(true);
    expect(syncRangeSchema.safeParse({ preset: "14d" }).success).toBe(true);
    expect(syncRangeSchema.safeParse({ preset: "custom", fromDate: "2026-11-01", toDate: "2026-11-15" }).success).toBe(true);
    expect(syncRangeSchema.safeParse({ fromDate: "not-a-date" }).success).toBe(false);
  });
});
