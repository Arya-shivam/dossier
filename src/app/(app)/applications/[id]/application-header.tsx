import Link from "next/link";
import type { ReactNode } from "react";

import { PAGE_CONTAINER_CLASS, PageBar } from "@/components/page-header";
import { cn } from "@/lib/cn";

/**
 * The top of an application's page (APP-1): the page bar with the breadcrumb,
 * the title and the actions (status, downloads), then the meta line and the
 * tabs.
 */
export function ApplicationHeader({
  title,
  meta,
  actions,
  children,
}: {
  title: string;
  /** Location, work mode, salary, deadline, created: whichever are known. */
  meta: string[];
  actions: ReactNode;
  /** The tab list, drawn on the header's bottom line. */
  children?: ReactNode;
}) {
  const name = title.trim() || "Untitled application";
  return (
    <>
      <PageBar>
        <div className="flex min-w-0 flex-[1_1_360px] flex-col gap-2">
          <nav aria-label="Breadcrumb">
            <ol className="flex gap-1.5 text-meta text-muted">
              <li>
                <Link href="/applications" className="text-muted hover:text-ink">
                  Applications
                </Link>
              </li>
              <li aria-hidden="true">/</li>
            </ol>
          </nav>
          <h1 className="font-serif text-title leading-[1.2] tracking-[-0.015em] text-pretty">{name}</h1>
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div>
      </PageBar>
      <div className={cn(PAGE_CONTAINER_CLASS, "shrink-0 flex flex-col gap-[18px] border-b border-line pt-4")}>
        {meta.length > 0 && (
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-control text-muted">
            {meta.map((part) => (
              <span key={part}>{part}</span>
            ))}
          </p>
        )}
        {children}
      </div>
    </>
  );
}
