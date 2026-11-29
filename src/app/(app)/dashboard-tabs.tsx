"use client";

import { useState, type ReactNode } from "react";

import { PAGE_CONTAINER_CLASS } from "@/components/page-header";
import { cn } from "@/lib/cn";

type DashboardTab = "daily" | "jobs" | "all";

/**
 * Flat underline tab bar for `/` so Morning Daily Hub stays calm by default
 * while Job Search analytics remain one click away with zero box clutter.
 */
export function DashboardTabs({
  briefing,
  jobSearch,
  attentionCount,
}: {
  briefing: ReactNode;
  jobSearch: ReactNode;
  attentionCount: number;
}) {
  const [tab, setTab] = useState<DashboardTab>("daily");

  const tabs: { id: DashboardTab; label: string; badge?: number }[] = [
    { id: "daily", label: "Daily Hub" },
    { id: "jobs", label: "Job Search", badge: attentionCount > 0 ? attentionCount : undefined },
    { id: "all", label: "All" },
  ];

  return (
    <div className="flex flex-col gap-6">
      <div className={PAGE_CONTAINER_CLASS}>
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-line">
          <div role="tablist" aria-label="Dashboard sections" className="-mb-px flex items-center gap-6">
            {tabs.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(item.id)}
                  className={cn(
                    "relative flex items-center gap-2 border-b-2 pb-3 text-sm transition-colors",
                    active
                      ? "border-ink font-semibold text-ink"
                      : "border-transparent font-medium text-muted hover:text-ink",
                  )}
                >
                  <span>{item.label}</span>
                  {item.badge !== undefined && (
                    <span className={cn("text-xs tabular-nums", active ? "font-semibold text-ink" : "text-muted")}>
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <p className="pb-3 text-meta text-muted">
            {tab === "daily"
              ? "Office vs Personal work, inbox, learning, and bookmarks"
              : tab === "jobs"
                ? "Application funnel, weekly pace, follow-ups, and calendar"
                : "Daily Hub and Job Search together"}
          </p>
        </div>
      </div>

      {tab === "daily" && briefing}
      {tab === "jobs" && jobSearch}
      {tab === "all" && (
        <div className="flex flex-col gap-10">
          {briefing}
          <div className="border-t border-line pt-8">{jobSearch}</div>
        </div>
      )}
    </div>
  );
}
