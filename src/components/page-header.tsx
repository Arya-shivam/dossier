import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

import { PageBarIcon } from "./page-bar-icon";

/** Shared fluid content wrapper so every header and screen body share identical left/right edges. */
export const PAGE_CONTAINER_CLASS = "mx-auto w-full max-w-[1440px] px-4 sm:px-6 lg:px-8";

export type PageHeaderProps = {
  title: ReactNode;
  /** A line or two under the bar that says what the screen is for. */
  description?: ReactNode;
  /** Buttons or status at the bar's right end, e.g. "Saved just now" and a primary action. */
  actions?: ReactNode;
  /** Before the title, e.g. a breadcrumb back to the list. Replaces the section's icon. */
  before?: ReactNode;
  /** Screen body rendered in the clipped scroll viewport strictly below the pinned PageBar. */
  children?: ReactNode;
  /** Whether the body container scrolls vertically (`false` for full-height split/board layouts). */
  scroll?: boolean;
};

/**
 * The bar across the top of every signed-in screen: the section's icon, the
 * screen's title and its actions. When `children` is supplied, the page body
 * renders inside `.almanac-scroll-body` strictly below the bar so cards never
 * scroll behind the Good Morning / page bar or sidebar.
 */
export function PageHeader({ title, description, actions, before, children, scroll = true }: PageHeaderProps) {
  const desc = description ? (
    <div className={cn(PAGE_CONTAINER_CLASS, "pt-1 pb-4")}>
      <p className="almanac-page-desc max-w-[760px] text-lead text-pretty text-muted">{description}</p>
    </div>
  ) : (
    <div aria-hidden="true" className="h-3" />
  );

  const bar = (
    <PageBar>
      <div className="flex min-w-0 items-center gap-3">
        {before ?? <PageBarIcon />}
        <h1 className="font-serif text-title text-pretty text-ink">{title}</h1>
      </div>
      {actions && <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div>}
    </PageBar>
  );

  if (children !== undefined) {
    return (
      <>
        {bar}
        <div
          className={cn(
            "almanac-scroll-body flex min-h-0 flex-1 flex-col",
            scroll ? "overflow-y-auto scrollbar-subtle" : "overflow-hidden",
          )}
        >
          {desc}
          {children}
        </div>
      </>
    );
  }

  return (
    <>
      {bar}
      {desc}
    </>
  );
}

/**
 * The bar itself, for screens that fill it some other way (a loading
 * skeleton, an error). Pinned above `.almanac-scroll-body` so content never
 * slides behind it.
 */
export function PageBar({ children }: { children: ReactNode }) {
  return (
    <div className="almanac-pagebar-wrap relative z-20 shrink-0 -mx-px bg-paper pt-2">
      <div className="almanac-pagebar rounded-t-panel border border-b-0 border-line-card bg-surface">
        <div className={cn("almanac-pagebar-inner flex min-h-12 flex-wrap items-center justify-between gap-x-6 gap-y-3", PAGE_CONTAINER_CLASS, "pt-5 pb-4")}>
          {children}
        </div>
      </div>
    </div>
  );
}

/** Standard fluid page body container with equal left/right margins and consistent vertical rhythm. */
export function PageContainer({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn(PAGE_CONTAINER_CLASS, "flex flex-col gap-5 pb-12", className)}>{children}</div>;
}
