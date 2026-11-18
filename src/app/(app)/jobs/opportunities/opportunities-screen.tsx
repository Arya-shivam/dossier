"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";

import { OpportunityDestinations } from "@/components/opportunity-destinations";
import { PageHeader } from "@/components/page-header";
import { toastResult } from "@/components/toast";
import type { ActionResult } from "@/lib/action";
import { Button, buttonClassName } from "@/components/ui/button";
import type { OpportunityCategory } from "@/lib/opportunities";
import type { ExternalOpportunity } from "@/lib/opportunities-data";

import { changeOpportunityCategory, dismissOpportunity } from "./actions";

const categories: { value: OpportunityCategory; label: string }[] = [
  { value: "relevant", label: "Relevant" },
  { value: "possible", label: "Possible" },
  { value: "other", label: "Other" },
];
const selectClass = "min-h-11 rounded-control border border-line-field bg-input px-3 py-2 text-sm text-ink";

/** A manual shortlist, grouped by the company captured in each source snapshot. */
export function OpportunitiesScreen({ opportunities }: { opportunities: ExternalOpportunity[] }) {
  const [category, setCategory] = useState<OpportunityCategory | "all">("all");
  const filterId = useId();
  const filtered = opportunities.filter((row) => category === "all" || row.opportunity.category === category);
  const groups = new Map<string, { company: string; rows: ExternalOpportunity[] }>();
  for (const row of filtered) {
    const company = row.company.trim() || "Company not specified";
    const key = company.toLocaleLowerCase();
    const group = groups.get(key);
    if (group) group.rows.push(row);
    else groups.set(key, { company, rows: [row] });
  }

  return (
    <>
      <PageHeader
        title="Opportunities"
        description="Saved hiring roles from Monid and connected assistants. Review source evidence and apply manually."
        before={<Link href="/jobs" className="text-sm text-muted hover:text-ink" aria-label="Back to Find jobs">←</Link>}
      />
      <div className="flex flex-col gap-6 px-5 pb-16 sm:px-10">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted" aria-live="polite">{filtered.length} {filtered.length === 1 ? "opportunity" : "opportunities"} · {groups.size} {groups.size === 1 ? "company" : "companies"}</p>
          <label htmlFor={filterId} className="flex items-center gap-3 text-sm">
            Category
            <select id={filterId} className={selectClass} value={category} onChange={(event) => setCategory(event.target.value as OpportunityCategory | "all")}>
              <option value="all">All categories</option>
              {categories.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
            </select>
          </label>
        </div>
        {!opportunities.length ? (
          <section className="flex flex-col gap-3 rounded-panel border border-line-card bg-card p-6">
            <h2 className="font-serif text-section">Find roles across job sources</h2>
            <p className="max-w-[680px] text-sm leading-relaxed">Choose Monid in Settings → Job search, then search hiring posts, job portals and indexed careers pages from Find jobs. Review and save each role separately.</p>
            <p className="max-w-[680px] text-sm text-muted">Discovery uses your Monid account and credits. Saving an opportunity never fills forms, sends messages or submits an application.</p>
            <Link href="/jobs" className={buttonClassName("secondary", "sm", "self-start")}>Find jobs</Link>
          </section>
        ) : !filtered.length ? (
          <p className="rounded-panel border border-line-card bg-card p-6 text-sm text-muted">No saved opportunities in this category. Choose another category to review the rest of your shortlist.</p>
        ) : (
          [...groups.entries()].map(([key, group]) => (
            <section key={key} className="flex flex-col gap-3" aria-label={group.company}>
              <h2 className="font-serif text-section">{group.company}</h2>
              <ul className="overflow-hidden rounded-panel border border-line-card bg-card">
                {group.rows.map((row) => <OpportunityRow key={row.id} row={row} />)}
              </ul>
            </section>
          ))
        )}
      </div>
    </>
  );
}

function OpportunityRow({ row }: { row: ExternalOpportunity }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const categoryId = useId();
  const run = (operation: () => Promise<ActionResult<null>>) => startTransition(async () => {
    const result = toastResult(await operation());
    if (result.ok) router.refresh();
  });
  return (
    <li className="flex flex-col gap-4 border-t border-line p-5 first:border-t-0 sm:p-6" aria-label={row.title} aria-busy={pending || undefined}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-medium">{row.title}</h3>
            <span className="shrink-0 rounded-control bg-track px-2 py-1 text-xs text-muted">Manual</span>
          </div>
          <p className="text-sm text-muted">{row.place || "Location not specified"}</p>
        </div>
        <Link href={row.applicationId ? `/applications/${encodeURIComponent(row.applicationId)}` : `/new?posting=${encodeURIComponent(row.id)}`} className={buttonClassName("secondary", "sm")}>
          {row.applicationId ? "Open application" : "Start application →"}
        </Link>
      </div>
      <p className="text-sm"><span className="font-medium">Matched skills</span>{row.opportunity.matchedSkills.length ? ` · ${row.opportunity.matchedSkills.join(", ")}` : " · No profile skill matches recorded."}</p>
      <OpportunityDestinations opportunity={row.opportunity} />
      <details className="text-sm">
        <summary className="cursor-pointer py-2 font-medium hover:text-primary-text">{row.opportunity.version === 2 && row.opportunity.evidenceKind === "search-result" ? "Captured indexed snippet · partial evidence" : "Captured posting snapshot"}</summary>
        <p className="mt-2 text-xs text-muted">Captured <time dateTime={row.opportunity.capturedAt}>{row.opportunity.capturedAt.slice(0, 10)}</time> · {row.opportunity.version === 2 && row.opportunity.evidenceKind === "search-result" ? "Partial indexed evidence, not a full job description or live vacancy check." : "Saved evidence, not a live vacancy check."}</p>
        <p className="mt-3 leading-relaxed whitespace-pre-wrap break-words text-document">{row.description}</p>
      </details>
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor={categoryId} className="flex items-center gap-3 text-sm">
          Category
          <select id={categoryId} className={selectClass} value={row.opportunity.category} disabled={pending} onChange={(event) => run(() => changeOpportunityCategory({ id: row.id, category: event.target.value as OpportunityCategory }))}>
            {categories.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
          </select>
        </label>
        <Button size="sm" variant="text" className="ml-auto" disabled={pending} onClick={() => run(() => dismissOpportunity({ id: row.id }))}>Dismiss</Button>
      </div>
    </li>
  );
}
