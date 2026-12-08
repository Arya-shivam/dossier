"use client";

import { ArrowLeft, ArrowRight, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useMemo, useState, type CSSProperties } from "react";

import { AnimatedNumber } from "@/components/animated-number";
import { DeltaBadge } from "@/components/charts";
import type { ApplicationStatus } from "@/generated/prisma/enums";
import { cn } from "@/lib/cn";
import type { DashboardShowcaseData, ShowcaseBarPoint } from "@/lib/daily-briefing/dashboard-showcase";
import { statusInfo } from "@/lib/status";

const AVATAR_TONES = [
  "bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300",
  "bg-lime-100 text-lime-800 dark:bg-lime-950/60 dark:text-lime-300",
  "bg-violet-100 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300",
  "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
  "bg-cyan-100 text-cyan-800 dark:bg-cyan-950/60 dark:text-cyan-300",
  "bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300",
];

function companyInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return parts.slice(0, 2).map((p) => p[0]!.toUpperCase()).join("") || "A";
}

function avatarTone(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return AVATAR_TONES[Math.abs(hash) % AVATAR_TONES.length]!;
}

function relativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const days = Math.max(0, Math.floor(diffMs / 86_400_000));
  if (days === 0) return "Updated today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return weeks === 1 ? "A week ago" : `${weeks} weeks ago`;
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function statusPillTone(status: ApplicationStatus): string {
  switch (status) {
    case "OFFER":
    case "ACCEPTED":
      return "bg-lime-surface text-lime-text";
    case "INTERVIEW":
      return "bg-cyan-surface text-cyan-text";
    case "SCREENING":
      return "bg-amber-surface text-amber-text";
    case "REJECTED":
      return "bg-rose-surface text-rose-text";
    case "SENT":
      return "bg-selected text-primary-text";
    default:
      return "bg-track text-muted";
  }
}

/** BoardUI-inspired 2x2 Bento hero grid: Recent applications, Lime capsule bar chart, Smooth lime area chart, Purple activity heatmap. */
export function DashboardBento({ data }: { data: DashboardShowcaseData }) {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <RecentApplicationsCard data={data} />
      <LimeCapsuleChartCard data={data} />
      <MomentumAreaCard data={data} />
      <ContributionsHeatmapCard data={data} />
    </div>
  );
}

/** Top-Left Bento Card (inspired by BoardUI "Recent hires"): 2x2 white cards + Previous / Next pagination. */
function RecentApplicationsCard({ data }: { data: DashboardShowcaseData }) {
  const PAGE_SIZE = 4;
  const [page, setPage] = useState(0);
  const totalPages = Math.max(1, Math.ceil(data.recentApplications.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const slice = data.recentApplications.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);

  return (
    <section
      aria-labelledby="recent-apps-heading"
      className="flex min-w-0 flex-col justify-between gap-4 rounded-panel border border-line-card bg-card p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="recent-apps-heading" className="text-[13.5px] font-medium text-muted">
            Recent applications
          </h2>
          <p className="text-[28px] leading-none font-semibold tracking-[-0.02em] text-ink tabular-nums">
            <AnimatedNumber value={data.totalApplications} />
          </p>
        </div>
        <Link
          href="/applications"
          className="inline-flex items-center gap-1 rounded-[8px] px-2 py-1 text-[12.5px] font-medium text-ink hover:bg-hover hover:text-ink"
        >
          Pipeline <ChevronRight size={14} aria-hidden="true" className="text-muted" />
        </Link>
      </div>

      {slice.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-[12px] border border-dashed border-line-field bg-card-inner px-4 py-10 text-center">
          <p className="text-sm font-medium text-ink">No applications yet</p>
          <p className="max-w-[260px] text-meta text-muted">
            Paste a job posting to create your first tailored application card here.
          </p>
          <Link
            href="/new?fresh=1"
            className="mt-1 inline-flex items-center rounded-control bg-primary px-3 py-1.5 text-xs font-medium text-on-primary shadow-cta hover:bg-primary-hover hover:text-on-primary"
          >
            + New application
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {slice.map((app) => {
            const info = statusInfo(app.status);
            return (
              <Link
                key={app.id}
                href={`/applications/${app.id}`}
                className="group flex min-w-0 flex-col justify-between gap-3 rounded-[12px] border border-line-card bg-card-inner p-3.5 text-ink shadow-raised motion-safe:transition-[border-color,box-shadow] hover:border-line-strong hover:text-ink hover:shadow-page"
              >
                <div className="flex items-center gap-2.5">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "grid size-9 shrink-0 place-items-center rounded-full text-xs font-semibold",
                      avatarTone(app.company),
                    )}
                  >
                    {companyInitials(app.company)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13.5px] font-semibold text-ink group-hover:text-primary-text">
                      {app.company}
                    </p>
                    <p className="truncate text-[11.5px] text-muted">{relativeTime(app.updatedAt)}</p>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 rounded-[8px] bg-card px-2.5 py-1.5">
                  <span className="truncate text-[12px] font-medium text-muted">{app.role}</span>
                  <span className={cn("shrink-0 rounded-[6px] px-1.5 py-0.5 text-[10.5px] font-semibold", statusPillTone(app.status))}>
                    {info.label}
                  </span>
                </div>
              </Link>
            );
          })}
        </div>
      )}

      <div className="grid grid-cols-2 gap-2.5 pt-0.5">
        <button
          type="button"
          disabled={safePage === 0}
          onClick={() => setPage((p) => Math.max(0, p - 1))}
          className="flex items-center justify-center gap-1.5 rounded-control border border-line-control bg-card-inner px-3 py-2 text-[13px] font-medium text-ink shadow-control hover:border-line-strong hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45"
        >
          <ArrowLeft size={14} aria-hidden="true" />
          Previous
        </button>
        <button
          type="button"
          disabled={safePage >= totalPages - 1}
          onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
          className="flex items-center justify-center gap-1.5 rounded-control border border-line-control bg-card-inner px-3 py-2 text-[13px] font-medium text-ink shadow-control hover:border-line-strong hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45"
        >
          Next
          <ArrowRight size={14} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}

/** Top-Right Bento Card (inspired by BoardUI "Earned so far"): Lime vertical capsule bars inside soft gray tracks. */
function LimeCapsuleChartCard({ data }: { data: DashboardShowcaseData }) {
  const [granularity, setGranularity] = useState<"weekly" | "monthly">("monthly");
  const [hovered, setHovered] = useState<number | null>(null);
  const series = granularity === "weekly" ? data.weeklyBars : data.monthlyBars;

  const total = useMemo(() => series.reduce((acc, p) => acc + p.value, 0), [series]);
  const recentHalf = useMemo(() => series.slice(-6).reduce((acc, p) => acc + p.value, 0), [series]);
  const prevHalf = useMemo(() => series.slice(0, 6).reduce((acc, p) => acc + p.value, 0), [series]);
  const max = Math.max(1, ...series.map((p) => p.value));
  const mid = Math.ceil(max / 2);

  return (
    <section
      aria-labelledby="activity-bars-heading"
      className="flex min-w-0 flex-col justify-between gap-5 rounded-panel border border-line-card bg-card p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="activity-bars-heading" className="text-[13.5px] font-medium text-muted">
            Workspace activity
          </h2>
          <div className="flex items-center gap-2.5">
            <span className="text-[28px] leading-none font-semibold tracking-[-0.02em] text-ink tabular-nums">
              <AnimatedNumber value={total} />
            </span>
            <DeltaBadge current={recentHalf} previous={prevHalf} />
          </div>
        </div>
        <GranularityTabs value={granularity} onChange={setGranularity} />
      </div>

      <div className="flex gap-3 pt-1">
        <div className="flex h-[182px] flex-col justify-between pb-6 text-right text-[11px] text-faint tabular-nums">
          <span>{max}</span>
          <span>{mid}</span>
          <span>0</span>
        </div>
        <div className="grid min-w-0 flex-1 grid-cols-12 items-end gap-1.5 sm:gap-2.5">
          {series.map((point, index) => {
            const pct = point.value > 0 ? Math.max(14, Math.round((point.value / max) * 100)) : 0;
            const isHovered = hovered === index;
            return (
              <div
                key={`${granularity}-${point.label}-${index}`}
                onPointerEnter={() => setHovered(index)}
                onPointerLeave={() => setHovered((cur) => (cur === index ? null : cur))}
                className="relative flex flex-col items-center gap-2"
              >
                {isHovered && (
                  <div
                    className={cn(
                      "pointer-events-none absolute -top-11 z-20 rounded-[8px] bg-inverse px-2.5 py-1.5 text-[11px] whitespace-nowrap text-on-inverse shadow-menu",
                      index < 2 ? "left-0" : index > series.length - 3 ? "right-0" : "left-1/2 -translate-x-1/2",
                    )}
                  >
                    <span className="font-semibold tabular-nums">{point.value}</span>{" "}
                    <span className="opacity-80">{point.detail}</span>
                  </div>
                )}
                <div className="relative flex h-[156px] w-full max-w-[22px] items-end overflow-hidden rounded-[8px] bg-track">
                  {pct > 0 && (
                    <span
                      className={cn(
                        "almanac-bar-rise w-full rounded-[8px] bg-lime motion-safe:transition-[filter,opacity]",
                        hovered !== null && !isHovered && "opacity-65",
                        isHovered && "brightness-105",
                      )}
                      style={
                        {
                          height: `${pct}%`,
                          "--stagger": `${index * 28}ms`,
                        } as CSSProperties
                      }
                    />
                  )}
                </div>
                <span className="w-full truncate text-center text-[11px] text-muted">
                  {granularity === "monthly" ? point.label : index % 2 === 0 ? point.label.split(" ")[1] ?? point.label : ""}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

/** Middle-Left Bento Card (inspired by BoardUI "Revenue"): Smooth lime spline area chart. */
function MomentumAreaCard({ data }: { data: DashboardShowcaseData }) {
  const [granularity, setGranularity] = useState<"weekly" | "monthly">("monthly");
  const [hovered, setHovered] = useState<number | null>(null);
  const series: ShowcaseBarPoint[] = granularity === "weekly" ? data.weeklyMomentum : data.monthlyMomentum;

  const total = useMemo(() => series.reduce((acc, p) => acc + p.value, 0), [series]);
  const recentHalf = useMemo(() => series.slice(-6).reduce((acc, p) => acc + p.value, 0), [series]);
  const prevHalf = useMemo(() => series.slice(0, 6).reduce((acc, p) => acc + p.value, 0), [series]);

  const W = 520;
  const H = 160;
  const padX = 12;
  const padY = 14;
  const max = Math.max(1, ...series.map((p) => p.value));

  const coords = series.map((p, i) => {
    const x = padX + (i / Math.max(1, series.length - 1)) * (W - padX * 2);
    const y = H - padY - (p.value / max) * (H - padY * 2);
    return { x, y, point: p };
  });

  // Smooth Catmull-Rom-like cubic path
  let linePath = "";
  if (coords.length > 0) {
    linePath = `M ${coords[0]!.x.toFixed(1)} ${coords[0]!.y.toFixed(1)}`;
    for (let i = 0; i < coords.length - 1; i++) {
      const p0 = coords[Math.max(0, i - 1)]!;
      const p1 = coords[i]!;
      const p2 = coords[i + 1]!;
      const p3 = coords[Math.min(coords.length - 1, i + 2)]!;
      const cp1x = p1.x + (p2.x - p0.x) / 6;
      const cp1y = Math.min(H - padY, Math.max(padY, p1.y + (p2.y - p0.y) / 6));
      const cp2x = p2.x - (p3.x - p1.x) / 6;
      const cp2y = Math.min(H - padY, Math.max(padY, p2.y - (p3.y - p1.y) / 6));
      linePath += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
    }
  }
  const areaPath =
    coords.length > 0
      ? `${linePath} L ${coords.at(-1)!.x.toFixed(1)} ${H - padY} L ${coords[0]!.x.toFixed(1)} ${H - padY} Z`
      : "";

  const activePoint = hovered !== null ? coords[hovered] : null;

  return (
    <section
      aria-labelledby="momentum-heading"
      className="flex min-w-0 flex-col justify-between gap-4 rounded-panel border border-line-card bg-card p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="momentum-heading" className="text-[13.5px] font-medium text-muted">
            Search momentum
          </h2>
          <div className="flex items-center gap-2.5">
            <span className="text-[28px] leading-none font-semibold tracking-[-0.02em] text-ink tabular-nums">
              <AnimatedNumber value={total} />
            </span>
            <DeltaBadge current={recentHalf} previous={prevHalf} />
          </div>
        </div>
        <GranularityTabs value={granularity} onChange={setGranularity} />
      </div>

      <div className="relative flex gap-3 pt-1">
        <div className="flex h-[160px] flex-col justify-between py-2 text-right text-[11px] text-faint tabular-nums">
          <span>{max}</span>
          <span>{Math.ceil(max / 2)}</span>
          <span>0</span>
        </div>
        <div className="relative min-w-0 flex-1">
          <svg viewBox={`0 0 ${W} ${H}`} className="h-[160px] w-full overflow-visible" role="img" aria-label="Search momentum over time">
            <defs>
              <linearGradient id="almanac-lime-area" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--color-lime)" stopOpacity="0.28" />
                <stop offset="100%" stopColor="var(--color-lime)" stopOpacity="0.01" />
              </linearGradient>
            </defs>
            {areaPath && <path d={areaPath} fill="url(#almanac-lime-area)" />}
            {linePath && (
              <path
                d={linePath}
                fill="none"
                stroke="var(--color-lime-deep)"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
            {activePoint && (
              <>
                <line
                  x1={activePoint.x}
                  y1={padY}
                  x2={activePoint.x}
                  y2={H - padY}
                  stroke="var(--color-line-strong)"
                  strokeDasharray="3 3"
                />
                <circle
                  cx={activePoint.x}
                  cy={activePoint.y}
                  r="5"
                  fill="var(--color-lime-deep)"
                  stroke="var(--color-surface)"
                  strokeWidth="2.5"
                />
              </>
            )}
            {coords.map((c, idx) => (
              <rect
                key={idx}
                x={c.x - W / series.length / 2}
                y={0}
                width={W / series.length}
                height={H}
                fill="transparent"
                onPointerEnter={() => setHovered(idx)}
                onPointerLeave={() => setHovered((cur) => (cur === idx ? null : cur))}
              />
            ))}
          </svg>

          {activePoint && (
            <div
              className="pointer-events-none absolute top-0 right-2 rounded-[8px] bg-inverse px-2.5 py-1 text-[11px] text-on-inverse shadow-menu"
            >
              <span className="font-semibold tabular-nums">{activePoint.point.value}</span>{" "}
              <span className="opacity-80">{activePoint.point.detail}</span>
            </div>
          )}

          <div className="mt-1 grid grid-cols-12 text-center text-[11px] text-muted">
            {series.map((p, i) => (
              <span key={`${granularity}-lbl-${i}`} className="truncate">
                {granularity === "monthly" ? p.label : i % 2 === 0 ? p.label.split(" ")[1] ?? p.label : ""}
              </span>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

/** Middle-Right Bento Card (inspired by BoardUI "Contributions this year"): 4 crisp white mini-stat cards + violet heatmap grid. */
function ContributionsHeatmapCard({ data }: { data: DashboardShowcaseData }) {
  const max = Math.max(1, ...data.heatmapDays.map((d) => d.count));
  const levelClass = (count: number) => {
    if (count <= 0) return "bg-heat-0";
    const ratio = count / max;
    if (ratio <= 0.25) return "bg-heat-1";
    if (ratio <= 0.55) return "bg-heat-2";
    if (ratio <= 0.8) return "bg-heat-3";
    return "bg-heat-4";
  };

  const miniStats = [
    { label: "Total actions", value: String(data.heatmapTotal) },
    { label: "Peak day", value: String(data.peakDayCount) },
    { label: "Active days", value: `${data.activeDays}d` },
    { label: "Top streak", value: `${data.topStreak} days` },
  ];

  return (
    <section
      aria-labelledby="contributions-heading"
      className="flex min-w-0 flex-col justify-between gap-4 rounded-panel border border-line-card bg-card p-5"
    >
      <div className="flex flex-col gap-1">
        <h2 id="contributions-heading" className="text-[13.5px] font-medium text-muted">
          Contributions &amp; consistency
        </h2>
        <div className="flex items-center gap-2.5">
          <span className="text-[28px] leading-none font-semibold tracking-[-0.02em] text-ink tabular-nums">
            <AnimatedNumber value={data.heatmapTotal} />
          </span>
          {data.heatmapDeltaPct !== null && (
            <DeltaBadge
              current={data.heatmapDeltaPct >= 0 ? 1 : 0}
              previous={1}
              label={`${data.heatmapDeltaPct >= 0 ? "+" : ""}${data.heatmapDeltaPct}%`}
            />
          )}
        </div>
      </div>

      {/* 4 crisp white inner stat cards */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {miniStats.map((stat) => (
          <div
            key={stat.label}
            className="flex flex-col gap-0.5 rounded-[11px] border border-line-card bg-card-inner px-3 py-2.5 shadow-raised"
          >
            <span className="text-[14px] leading-tight font-semibold text-ink tabular-nums">{stat.value}</span>
            <span className="truncate text-[11.5px] text-muted">{stat.label}</span>
          </div>
        ))}
      </div>

      {/* Purple BoardUI rounded-square heatmap */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between text-[12px]">
          <span className="font-medium text-muted">Activity</span>
          <span className="flex items-center gap-1 text-[11px] text-faint">
            Less
            <span className="size-2.5 rounded-[3px] bg-heat-0" />
            <span className="size-2.5 rounded-[3px] bg-heat-1" />
            <span className="size-2.5 rounded-[3px] bg-heat-2" />
            <span className="size-2.5 rounded-[3px] bg-heat-3" />
            <span className="size-2.5 rounded-[3px] bg-heat-4" />
            More
          </span>
        </div>
        <div className="overflow-x-auto pb-1 scrollbar-subtle">
          <div
            role="img"
            aria-label={`Daily activity over the last ${data.heatmapDays.length} days: ${data.heatmapTotal} total`}
            className="grid grid-flow-col grid-rows-7 gap-[4px]"
          >
            {data.heatmapDays.map((day, index) => (
              <span
                key={day.date}
                title={`${day.date}: ${day.count} ${day.count === 1 ? "action" : "actions"}`}
                className={cn(
                  "almanac-heat-pop size-[13px] rounded-[3.5px] sm:size-[14px]",
                  levelClass(day.count),
                )}
                style={{ "--stagger": `${Math.min(index, 40) * 6}ms` } as CSSProperties}
              />
            ))}
          </div>
          {data.heatmapMonths.length > 0 && (
            <div className="mt-1.5 flex justify-between text-[11px] text-muted">
              {data.heatmapMonths.map((m) => (
                <span key={`${m.label}-${m.col}`}>{m.label}</span>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function GranularityTabs({
  value,
  onChange,
}: {
  value: "weekly" | "monthly";
  onChange: (next: "weekly" | "monthly") => void;
}) {
  return (
    <div className="inline-flex items-center gap-1 rounded-[9px] bg-surface/60 p-0.5 text-[12px]">
      {(["weekly", "monthly"] as const).map((opt) => {
        const active = value === opt;
        return (
          <button
            key={opt}
            type="button"
            onClick={() => onChange(opt)}
            className={cn(
              "rounded-[7px] px-2.5 py-1 font-medium capitalize motion-safe:transition-colors",
              active ? "bg-card-inner text-ink shadow-raised" : "text-muted hover:text-ink",
            )}
          >
            {opt}
          </button>
        );
      })}
    </div>
  );
}
