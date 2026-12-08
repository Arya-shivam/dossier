import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

import { PageBarIcon } from "./page-bar-icon";

/** Shared fluid content wrapper so every header and screen body share identical left/right edges. */
export const PAGE_CONTAINER_CLASS = "mx-auto w-full max-w-[1440px] px-5 sm:px-7 lg:px-8";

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
 * Clean BoardUI-style top page header: crisp title + subtle subtitle + right-aligned actions
 * over pure white workspace surface, pinned cleanly above `.almanac-scroll-body`.
 */
export function PageHeader({ title, description, actions, before, children, scroll = true }: PageHeaderProps) {
  const desc = description ? (
    <div className={cn(PAGE_CONTAINER_CLASS, "pt-3 pb-4")}>
      <p className="max-w-[760px] text-[13.5px] leading-relaxed text-pretty text-muted">{description}</p>
    </div>
  ) : (
    <div aria-hidden="true" className="h-4" />
  );

  const bar = (
    <PageBar>
      <div className="flex min-w-0 items-center gap-3">
        {before ?? <PageBarIcon />}
        <h1 className="text-title text-pretty text-ink">{title}</h1>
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
            "almanac-scroll-body flex min-h-0 flex-1 flex-col bg-surface",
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
 * The pinned top header bar itself, sitting cleanly on the white workspace canvas
 * with a crisp bottom hairline divider.
 */
export function PageBar({ children }: { children: ReactNode }) {
  return (
    <div className="almanac-pagebar-wrap relative z-20 shrink-0 border-b border-line bg-surface">
      <div className={cn("almanac-pagebar-inner flex min-h-[68px] flex-wrap items-center justify-between gap-x-6 gap-y-3", PAGE_CONTAINER_CLASS, "py-3.5")}>
        {children}
      </div>
    </div>
  );
}

/** Standard fluid page body container with equal left/right margins and consistent vertical rhythm. */
export function PageContainer({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn(PAGE_CONTAINER_CLASS, "flex flex-col gap-5 pb-12", className)}>{children}</div>;
}
