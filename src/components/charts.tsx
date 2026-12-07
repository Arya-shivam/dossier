import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";

import { AnimatedNumber } from "@/components/animated-number";
import { cn } from "@/lib/cn";

// Small server-rendered charts with GPU-accelerated from-zero CSS animations.
// Each one carries its numbers in words for screen readers (`aria-label` / a
// visible legend); the drawing is hidden.

/** One bar per day, oldest first; today's bar is mint. Rises smoothly from zero on load. */
export function DayBars({ values, label, className }: { values: number[]; label: string; className?: string }) {
  const max = Math.max(1, ...values);
  return (
    <div role="img" aria-label={label} className={cn("flex h-11 items-end gap-[3px]", className)}>
      {values.map((value, index) => (
        <span
          key={index}
          className={cn(
            "almanac-bar-rise flex-1 rounded-[3px] motion-safe:transition-[opacity,filter] hover:brightness-110",
            index === values.length - 1 ? "bg-mint" : value > 0 ? "bg-ink/75" : "bg-line",
          )}
          style={
            {
              height: value > 0 ? `${Math.max(10, (value / max) * 100)}%` : 2,
              "--stagger": `${index * 24}ms`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}

/** One square per day, darker for more: a GitHub-style activity strip. */
export function Heatstrip({ values, label }: { values: number[]; label: string }) {
  const max = Math.max(1, ...values);
  return (
    <div role="img" aria-label={label} className="grid grid-flow-col grid-rows-7 gap-[3px] overflow-x-auto">
      {values.map((value, index) => (
        <span
          key={index}
          className={cn("almanac-heat-pop size-3 rounded-[2px]", value === 0 && "bg-line")}
          style={
            {
              ...(value > 0
                ? { backgroundColor: `color-mix(in oklab, var(--color-mint) ${25 + (value / max) * 75}%, transparent)` }
                : {}),
              "--stagger": `${Math.min(index, 28) * 10}ms`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}

export type Segment = { label: string; value: number; color: string; href?: string };

/** One horizontal bar split into parts, expanding smoothly from zero on load. */
export function StackedBar({ segments, className }: { segments: Segment[]; className?: string }) {
  const present = segments.filter((segment) => segment.value > 0);
  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div aria-hidden="true" className="flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-line">
        <div className="almanac-bar-expand flex h-full w-full gap-0.5">
          {present.map((segment) => (
            <span key={segment.label} style={{ flex: segment.value, backgroundColor: segment.color }} />
          ))}
        </div>
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-meta text-muted">
        {segments.map((segment) => {
          const body = (
            <>
              <span aria-hidden="true" className="size-2 rounded-full" style={{ backgroundColor: segment.color }} />
              {segment.label} <span className="font-medium text-ink tabular-nums">{segment.value}</span>
            </>
          );
          return (
            <li key={segment.label}>
              {segment.href ? (
                <Link href={segment.href} className="flex items-center gap-1.5 hover:text-ink">
                  {body}
                </Link>
              ) : (
                <span className="flex items-center gap-1.5">{body}</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Done out of total as a ring, sweeping smoothly from zero on load. */
export function ProgressRing({ done, total, label, size = 56 }: { done: number; total: number; label: string; size?: number }) {
  const r = 15.9155; // circumference 100, so the dash is the percentage
  const percent = total === 0 ? 0 : Math.round((done / total) * 100);
  return (
    <div role="img" aria-label={`${label}: ${done} of ${total}`} className="relative shrink-0" style={{ width: size, height: size }}>
      <svg viewBox="0 0 36 36" className="size-full -rotate-90">
        <circle cx="18" cy="18" r={r} fill="none" strokeWidth="3.5" className="stroke-line" />
        <circle
          cx="18"
          cy="18"
          r={r}
          fill="none"
          strokeWidth="3.5"
          strokeLinecap="round"
          stroke="var(--color-mint)"
          strokeDasharray={`${percent} 100`}
          className="almanac-ring-draw"
        />
      </svg>
      <span className="absolute inset-0 grid place-items-center text-meta font-medium text-ink tabular-nums">
        {done}/{total}
      </span>
    </div>
  );
}

/** A labelled number with count-up micro-interaction, delta against prior period, and chart. */
export function StatTile({
  label,
  value,
  previous,
  href,
  children,
}: {
  label: string;
  value: number | string;
  /** The same count for the period before; shown as +n / −n. */
  previous?: number;
  href: string;
  children?: ReactNode;
}) {
  const delta = typeof value === "number" && previous !== undefined ? value - previous : null;
  return (
    <Link
      href={href}
      className="flex min-w-0 flex-col justify-between gap-3 rounded-card border border-line-card bg-card p-4 text-ink motion-safe:transition-[transform,background-color,border-color,box-shadow] motion-safe:duration-200 hover:border-line-strong hover:bg-hover hover:text-ink motion-safe:hover:-translate-y-0.5"
    >
      <span className="text-meta font-medium text-muted">{label}</span>
      <span className="flex items-baseline gap-2">
        <span className="text-[28px] leading-none font-medium tabular-nums">
          <AnimatedNumber value={value} />
        </span>
        {delta !== null && delta !== 0 && (
          <span className={cn("text-meta font-semibold tabular-nums", delta > 0 ? "text-mint-text" : "text-muted")}>
            {delta > 0 ? `+${delta}` : `−${-delta}`} vs last week
          </span>
        )}
      </span>
      {children}
    </Link>
  );
}

/** Counts per day for the last `days` days, oldest first, bucketed in `timeZone`. */
export function perDay(dates: (Date | null | undefined)[], days: number, timeZone?: string, now = new Date()): number[] {
  const key = (date: Date) => date.toLocaleDateString("en-CA", { timeZone });
  const keys = Array.from({ length: days }, (_, i) => key(new Date(now.getTime() - (days - 1 - i) * 86_400_000)));
  const counts = new Map(keys.map((k) => [k, 0]));
  for (const date of dates) {
    if (!date) continue;
    const k = key(date);
    if (counts.has(k)) counts.set(k, counts.get(k)! + 1);
  }
  return keys.map((k) => counts.get(k)!);
}

export const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
