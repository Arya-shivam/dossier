import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";

import { AnimatedNumber } from "@/components/animated-number";
import { cn } from "@/lib/cn";

// Server-rendered charts and BoardUI-inspired stat tiles with smooth CSS animations.
// Each chart carries its numbers in words for screen readers (`aria-label`).

/** One capsule bar per day inside a soft gray track, BoardUI lime green. */
export function DayBars({ values, label, className }: { values: number[]; label: string; className?: string }) {
  const max = Math.max(1, ...values);
  return (
    <div role="img" aria-label={label} className={cn("flex h-11 items-end gap-[4px]", className)}>
      {values.map((value, index) => (
        <span
          key={index}
          className="relative flex h-full flex-1 items-end overflow-hidden rounded-full bg-track"
        >
          {value > 0 && (
            <span
              className={cn(
                "almanac-bar-rise w-full rounded-full motion-safe:transition-[opacity,filter] hover:brightness-105",
                index === values.length - 1 ? "bg-lime-deep" : "bg-lime",
              )}
              style={
                {
                  height: `${Math.max(16, (value / max) * 100)}%`,
                  "--stagger": `${index * 22}ms`,
                } as CSSProperties
              }
            />
          )}
        </span>
      ))}
    </div>
  );
}

/** One rounded square per day, BoardUI purple/violet contribution ramp. */
export function Heatstrip({ values, label }: { values: number[]; label: string }) {
  const max = Math.max(1, ...values);
  const levelClass = (value: number) => {
    if (value <= 0) return "bg-heat-0";
    const ratio = value / max;
    if (ratio <= 0.25) return "bg-heat-1";
    if (ratio <= 0.55) return "bg-heat-2";
    if (ratio <= 0.8) return "bg-heat-3";
    return "bg-heat-4";
  };

  return (
    <div role="img" aria-label={label} className="grid grid-flow-col grid-rows-7 gap-[4px] overflow-x-auto">
      {values.map((value, index) => (
        <span
          key={index}
          className={cn("almanac-heat-pop size-3 rounded-[3.5px]", levelClass(value))}
          style={{ "--stagger": `${Math.min(index, 28) * 9}ms` } as CSSProperties}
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
      <div aria-hidden="true" className="flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-track">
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
              {segment.label} <span className="font-semibold text-ink tabular-nums">{segment.value}</span>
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
        <circle cx="18" cy="18" r={r} fill="none" strokeWidth="3.5" className="stroke-track" />
        <circle
          cx="18"
          cy="18"
          r={r}
          fill="none"
          strokeWidth="3.5"
          strokeLinecap="round"
          stroke="var(--color-lime)"
          strokeDasharray={`${percent} 100`}
          className="almanac-ring-draw"
        />
      </svg>
      <span className="absolute inset-0 grid place-items-center text-[11px] font-semibold text-ink tabular-nums">
        {done}/{total}
      </span>
    </div>
  );
}

/** BoardUI-style pastel delta pill (+14.8% lime, -2.1% rose, 0% neutral). */
export function DeltaBadge({ current, previous, label }: { current: number; previous?: number; label?: string }) {
  if (label) {
    return (
      <span className="inline-flex items-center rounded-[7px] bg-lime-surface px-2 py-0.5 text-[11.5px] font-semibold text-lime-text tabular-nums">
        {label}
      </span>
    );
  }
  if (previous === undefined) return null;
  const diff = current - previous;
  const pct =
    previous > 0
      ? `${diff > 0 ? "+" : ""}${((diff / previous) * 100).toFixed(1)}%`
      : diff > 0
        ? `+${diff}`
        : "0.0%";
  const tone =
    diff > 0
      ? "bg-lime-surface text-lime-text"
      : diff < 0
        ? "bg-rose-surface text-rose-text"
        : "bg-track text-muted";
  return (
    <span className={cn("inline-flex items-center rounded-[7px] px-2 py-0.5 text-[11.5px] font-semibold tabular-nums", tone)}>
      {pct}
    </span>
  );
}

/** A BoardUI-inspired KPI stat card: optional icon, label, large tabular number, pastel delta pill, and optional chart. */
export function StatTile({
  label,
  value,
  previous,
  href,
  icon,
  children,
}: {
  label: string;
  value: number | string;
  /** The same count for the period before; shown as a BoardUI pastel percentage pill. */
  previous?: number;
  href: string;
  icon?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Link
      href={href}
      className="flex min-w-0 flex-col justify-between gap-3 rounded-card border border-line-card bg-card p-4.5 text-ink motion-safe:transition-[transform,background-color,border-color,box-shadow] motion-safe:duration-200 hover:border-line-strong hover:bg-card-inner hover:text-ink hover:shadow-page"
    >
      <div className="flex flex-col gap-2">
        {icon && <span className="text-ink/80">{icon}</span>}
        <span className="text-[13px] font-medium text-muted">{label}</span>
      </div>
      <span className="flex flex-wrap items-center gap-2">
        <span className="text-[28px] leading-none font-semibold tracking-[-0.02em] tabular-nums">
          <AnimatedNumber value={value} />
        </span>
        {typeof value === "number" && previous !== undefined && <DeltaBadge current={value} previous={previous} />}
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
