import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

import { PAGE_CONTAINER_CLASS, PageBar } from "./page-header";
import { PageBarIcon } from "./page-bar-icon";

type Variant = "dashboard" | "list" | "document" | "form";

function Block({ className }: { className?: string }) {
  return <div className={cn("almanac-shimmer rounded-card border border-line-card bg-card", className)} />;
}

const bodies: Record<Variant, ReactNode> = {
  dashboard: (
    <div className={cn(PAGE_CONTAINER_CLASS, "flex flex-col gap-5 pb-12")}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <Block key={index} className="h-[138px]" />
        ))}
      </div>
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex flex-col gap-5">
          <Block className="h-44 rounded-panel" />
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Block className="h-56" />
            <Block className="h-56" />
          </div>
        </div>
        <Block className="hidden h-[430px] rounded-panel xl:block" />
      </div>
    </div>
  ),
  list: (
    <div className={cn(PAGE_CONTAINER_CLASS, "flex flex-col gap-5 pb-12")}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Block className="h-[126px] sm:col-span-2 lg:col-span-3" />
        <Block className="h-[126px]" />
      </div>
      <div className="flex flex-wrap gap-3">
        <Block className="h-10 w-72 max-w-full rounded-control" />
        <Block className="h-10 w-44 rounded-control" />
      </div>
      <div className="flex flex-col gap-3">
        {Array.from({ length: 5 }, (_, index) => (
          <Block key={index} className="h-16" />
        ))}
      </div>
    </div>
  ),
  document: (
    <div className="flex flex-1 flex-wrap border-t border-line">
      <div className="flex flex-[999_1_480px] justify-center bg-canvas px-10 max-sm:px-4 pt-11 pb-16">
        <Block className="aspect-[1/1.414] w-full max-w-[640px] rounded-none" />
      </div>
      <div className="flex flex-[1_0_300px] flex-col gap-3 px-7 pt-7">
        <Block className="h-5 w-40" />
        <Block className="h-24" />
        <Block className="h-24" />
      </div>
    </div>
  ),
  form: (
    <div className={cn(PAGE_CONTAINER_CLASS, "pb-12")}>
      <div className="flex max-w-[860px] flex-col gap-5">
        <Block className="h-48 rounded-panel" />
        <Block className="h-64 rounded-panel" />
        <Block className="h-40 rounded-panel" />
      </div>
    </div>
  ),
};

/**
 * Stands in for a screen while it loads (E11-4): frosted shimmer cards matching
 * the exact geometry of the header and content container so navigation feels
 * instant and never jumps horizontally.
 */
export function ScreenSkeleton({ label, variant }: { label: string; variant: Variant }) {
  return (
    <div role="status" className="flex min-h-0 flex-1 flex-col overflow-hidden animate-skeleton-in">
      <span className="sr-only">{label}</span>
      <div aria-hidden="true" className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <PageBar>
          <div className="flex min-w-0 items-center gap-3">
            <PageBarIcon />
            <div className="almanac-shimmer h-7 w-56 max-w-full rounded-control bg-track" />
          </div>
          <div className="flex items-center gap-2">
            <div className="almanac-shimmer h-9 w-28 rounded-control bg-track" />
            <div className="almanac-shimmer h-9 w-36 rounded-control bg-track" />
          </div>
        </PageBar>
        <div className="almanac-scroll-body flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-subtle">
          <div className={cn(PAGE_CONTAINER_CLASS, "pt-1 pb-4")}>
            <div className="almanac-shimmer h-[34px] w-[340px] max-w-full rounded-full border border-line-card bg-card" />
          </div>
          {bodies[variant]}
        </div>
      </div>
    </div>
  );
}
