"use client";

import { Building2, ChevronDown } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { PAGE_CONTAINER_CLASS } from "@/components/page-header";
import { StatusDot } from "@/components/ui/status-dot";
import type { ApplicationStatus } from "@/generated/prisma/enums";
import type { ApplicationRow } from "@/lib/applications-data";
import { NATURAL_ORDER, type Sort, type SortKey } from "@/lib/applications-list";
import { cn } from "@/lib/cn";
import { STATUSES } from "@/lib/status";

import { RowMenu } from "./row-menu";

const COLUMNS: { key: SortKey; label: string; className: string }[] = [
  { key: "role", label: "Role", className: "w-[34%]" },
  { key: "status", label: "Status", className: "w-[178px]" },
  { key: "match", label: "Match", className: "w-[104px]" },
  { key: "location", label: "Location", className: "w-[18%]" },
  { key: "sent", label: "Sent", className: "w-[96px]" },
  { key: "updated", label: "Updated", className: "w-[122px]" },
];

/** A column's direction as `aria-sort` names it. */
function direction({ key, reversed }: Sort): "ascending" | "descending" {
  const natural = NATURAL_ORDER[key];
  return reversed ? (natural === "ascending" ? "descending" : "ascending") : natural;
}

function matchPillTone(match: ApplicationRow["match"]): string {
  if (!match || match.total === 0) return "bg-track text-muted";
  const pct = match.hit / match.total;
  if (pct >= 0.7) return "bg-lime-surface text-lime-text";
  if (pct >= 0.45) return "bg-amber-surface text-amber-text";
  return "bg-rose-surface text-rose-text";
}

/**
 * BoardUI-style data table (LST-5, LST-6): crisp white outer panel, soft-gray
 * column header bar, pill status selector with dot + chevron, pastel match badges,
 * and click-anywhere row opening.
 */
export function Table({
  rows,
  sort,
  onSort,
  onMove,
}: {
  /** Already sorted by the server. */
  rows: ApplicationRow[];
  sort: Sort;
  onSort: (sort: Sort) => void;
  onMove: (row: ApplicationRow, to: ApplicationStatus) => void;
}) {
  const router = useRouter();
  return (
    // Relative, so screen-reader-only text is clipped with the table.
    <div className={cn(PAGE_CONTAINER_CLASS, "pb-16")}>
      <div className="relative overflow-x-auto rounded-panel border border-line-card bg-surface shadow-page">
        <table className="w-full min-w-[820px] table-fixed border-collapse text-left">
          <thead>
            <tr className="border-b border-line bg-card">
              {COLUMNS.map((column) => {
                const active = sort.key === column.key;
                return (
                  <th
                    key={column.key}
                    scope="col"
                    aria-sort={active ? direction(sort) : undefined}
                    className={cn("py-3 pr-4 font-medium first:pl-5", column.className)}
                  >
                    <button
                      type="button"
                      onClick={() => onSort({ key: column.key, reversed: active ? !sort.reversed : false })}
                      className={cn("text-[12px] font-medium hover:text-ink", active ? "text-ink" : "text-muted")}
                    >
                      {column.label}
                      {active && <span aria-hidden="true">{direction(sort) === "descending" ? " ↓" : " ↑"}</span>}
                    </button>
                  </th>
                );
              })}
              <th scope="col" className="w-14 pr-4 text-right">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.id}
                onClick={(event) => {
                  // The select, the menu and the link handle their own clicks.
                  if (!(event.target instanceof Element) || event.target.closest("a, button, select, [role=menu]")) return;
                  router.push(`/applications/${row.id}`);
                }}
                className="cursor-pointer border-b border-line last:border-b-0 motion-safe:transition-colors hover:bg-card/70"
              >
                <td className="py-3.5 pr-4 pl-5">
                  <div className="flex items-center gap-3">
                    <span
                      aria-hidden="true"
                      className="grid size-8 shrink-0 place-items-center rounded-full border border-line-card bg-card text-muted"
                    >
                      <Building2 size={14} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <Link href={`/applications/${row.id}`} className="block truncate text-[13.5px] font-semibold text-ink hover:text-primary-text">
                        {row.role}
                      </Link>
                      <span className="block truncate text-[12px] text-muted">
                        {row.company}
                        {row.archived && <span className="ml-2 rounded-[6px] bg-track px-1.5 py-0.5 text-[11px] font-medium">Archived</span>}
                      </span>
                    </div>
                  </div>
                </td>
                <td className="py-3.5 pr-4">
                  <span className="relative inline-flex max-w-full items-center gap-2 rounded-[9px] border border-line-control bg-card-inner py-1 pr-6 pl-2.5 shadow-control hover:border-line-strong">
                    <StatusDot status={row.status} />
                    <select
                      aria-label={`Status of ${[row.role, row.company].filter(Boolean).join(", ")}`}
                      value={row.status}
                      onChange={(event) => onMove(row, event.target.value as ApplicationStatus)}
                      className="min-w-0 cursor-pointer appearance-none bg-transparent text-[12.5px] font-medium text-ink focus:outline-none"
                    >
                      {STATUSES.map((status) => (
                        <option key={status.value} value={status.value}>
                          {status.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown size={13} aria-hidden="true" className="pointer-events-none absolute right-2 text-muted" />
                  </span>
                </td>
                <td className="py-3.5 pr-4 text-[12.5px] tabular-nums">
                  <span className={cn("inline-flex items-center rounded-[7px] px-2 py-0.5 font-semibold", matchPillTone(row.match))}>
                    {row.match ? `${row.match.hit}/${row.match.total}` : "Not matched"}
                  </span>
                </td>
                <td className="truncate py-3.5 pr-4 text-[13px] text-muted">{row.location || "Not given"}</td>
                <td className="py-3.5 pr-4 text-[13px] text-ink tabular-nums">{row.sent ?? "Not sent"}</td>
                <td className="py-3.5 pr-4 text-[13px] text-muted tabular-nums">{row.updated}</td>
                <td className="py-3.5 pr-4 text-right">
                  <RowMenu row={row} onMove={(to) => onMove(row, to)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
