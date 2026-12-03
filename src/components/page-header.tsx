import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

import { PageBarIcon } from "./page-bar-icon";

/** Shared fluid content wrapper so every header and screen body share identical left/right edges. */
export const PAGE_CONTAINER_CLASS = "mx-auto w-full max-w-[1440px] px-6 sm:px-8 lg:px-10";

export type PageHeaderProps = {
  title: ReactNode;
  /** A line or two under the bar that says what the screen is for. */
  description?: ReactNode;
  /** Buttons or status at the bar's right end, e.g. "Saved just now" and a primary action. */
  actions?: ReactNode;
  /** Before the title, e.g. a breadcrumb back to the list. Replaces the section's icon. */
  before?: ReactNode;
};

/**
 * The bar across the top of every signed-in screen: the
 * section's icon, the screen's title and its actions, staying in view while
 * the page scrolls. The description, if any, sits under it.
 */
export function PageHeader({ title, description, actions, before }: PageHeaderProps) {
  return (
    <>
      <PageBar>
        <div className="flex min-w-0 items-center gap-3">
          {before ?? <PageBarIcon />}
          <h1 className="font-serif text-title text-pretty text-ink">{title}</h1>
        </div>
        {actions && <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div>}
      </PageBar>
      {/* The screen's content starts cleanly under the bar, sharing the same left/right container edges. */}
      {description ? (
        <div className={cn(PAGE_CONTAINER_CLASS, "pt-1 pb-6")}>
          <p className="max-w-[760px] text-lead text-pretty text-muted">{description}</p>
        </div>
      ) : (
        <div aria-hidden="true" className="h-6" />
      )}
    </>
  );
}

/**
 * The bar itself, for screens that fill it some other way (a loading
 * skeleton, an error). Sticks to the top of the window; the shell's colour
 * behind it fills its rounded corners, so the page doesn't show through.
 */
export function PageBar({ children }: { children: ReactNode }) {
  return (
    // -mx-px: over the panel's side borders, so the bar's own line up with them.
    // pt-2: the shell's 8px above the panel, as at its sides and bottom; it
    // stays while the bar sticks, so nothing scrolls by above it.
    <div className="sticky top-0 z-20 -mx-px bg-paper pt-2 max-sm:static">
      <div className="rounded-t-panel border border-b-0 border-line-card bg-surface">
        <div className={cn(PAGE_CONTAINER_CLASS, "flex min-h-12 flex-wrap items-center justify-between gap-x-6 gap-y-3 pt-6 pb-4")}>
          {children}
        </div>
      </div>
    </div>
  );
}

/** Standard fluid page body container with equal left/right margins and consistent vertical rhythm. */
export function PageContainer({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn(PAGE_CONTAINER_CLASS, "flex flex-col gap-6 pb-16", className)}>{children}</div>;
}
