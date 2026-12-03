import { z } from "zod";

export const SYNC_RANGE_PRESETS = ["1d", "3d", "7d", "14d", "30d", "60d", "90d", "custom"] as const;
export type SyncRangePreset = (typeof SYNC_RANGE_PRESETS)[number];
export type FixedSyncRangePreset = Exclude<SyncRangePreset, "custom">;

export const SYNC_RANGE_PRESET_OPTIONS: { value: SyncRangePreset; label: string; days?: number }[] = [
  { value: "1d", label: "Last 24 hours", days: 1 },
  { value: "3d", label: "Last 3 days", days: 3 },
  { value: "7d", label: "Last 7 days", days: 7 },
  { value: "14d", label: "Last 14 days", days: 14 },
  { value: "30d", label: "Last 30 days", days: 30 },
  { value: "60d", label: "Last 60 days", days: 60 },
  { value: "90d", label: "Last 90 days", days: 90 },
  { value: "custom", label: "Custom dates…" },
];

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

export const syncRangeSchema = z.object({
  preset: z.enum(SYNC_RANGE_PRESETS).optional(),
  fromDate: z.string().regex(YMD_RE, "Use YYYY-MM-DD format.").optional(),
  toDate: z.string().regex(YMD_RE, "Use YYYY-MM-DD format.").optional(),
});

export type SyncRangeInput = z.infer<typeof syncRangeSchema>;

export type ResolvedSyncWindow = {
  since: Date;
  until: Date;
  sinceIso: string;
  untilIso: string;
  sinceDay: string;
  untilDay: string;
  days: number;
  label: string;
  isExplicit: boolean;
  hasUpperBound: boolean;
  gmailQuery: string;
  spamQuery: string;
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Formats a Date as YYYY-MM-DD in UTC. */
export function toUtcYmd(date: Date): string {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

/** Formats a Date as YYYY-MM-DD in local time (for `<input type="date">` defaults). */
export function toLocalYmd(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** Formats YYYY-MM-DD as Gmail's YYYY/MM/DD date filter. */
function ymdToGmail(ymd: string): string {
  return ymd.replaceAll("-", "/");
}

/** Parses YYYY-MM-DD into a UTC Date at either start or end of day. */
function parseYmdUtc(ymd: string, boundary: "start" | "end"): Date | null {
  if (!YMD_RE.test(ymd)) return null;
  const [y, m, d] = ymd.split("-").map(Number);
  const date =
    boundary === "start"
      ? new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0))
      : new Date(Date.UTC(y, m - 1, d, 23, 59, 59, 999));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date;
}

function addUtcDays(ymd: string, deltaDays: number): string {
  const base = parseYmdUtc(ymd, "start");
  if (!base) return ymd;
  return toUtcYmd(new Date(base.getTime() + deltaDays * MS_PER_DAY));
}

function formatShortRangeLabel(fromYmd: string, toYmd: string): string {
  const from = parseYmdUtc(fromYmd, "start");
  const to = parseYmdUtc(toYmd, "start");
  if (!from || !to) return `${fromYmd} – ${toYmd}`;
  const fmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  if (fromYmd === toYmd) return fmt.format(from);
  return `${fmt.format(from)} – ${fmt.format(to)}`;
}

/**
 * Resolves an optional user-selected sync range (preset or custom from/to dates)
 * into concrete UTC bounds, Gmail query syntax, and a human-readable label.
 *
 * Gmail search note: `after:YYYY/MM/DD` is inclusive of that day, while
 * `before:YYYY/MM/DD` is exclusive, so an inclusive custom `toDate` emits
 * `before:<toDate + 1 day>`.
 */
export function resolveSyncWindow(
  range: SyncRangeInput | undefined,
  {
    defaultDays = 7,
    maxDays = 90,
    now = new Date(),
  }: { defaultDays?: number; maxDays?: number; now?: Date } = {},
): ResolvedSyncWindow {
  const hasExplicitInput = Boolean(range && (range.preset || range.fromDate || range.toDate));

  // 1. Custom date range (or explicit fromDate / toDate without a fixed preset)
  const isCustom =
    range?.preset === "custom" ||
    (!range?.preset && Boolean(range?.fromDate || range?.toDate));

  if (isCustom && range) {
    const parsedFrom = range.fromDate ? parseYmdUtc(range.fromDate, "start") : null;
    const parsedTo = range.toDate ? parseYmdUtc(range.toDate, "end") : null;

    let until = parsedTo ?? now;
    let since = parsedFrom ?? new Date(until.getTime() - defaultDays * MS_PER_DAY);

    // Gracefully normalize reversed dates
    if (since.getTime() > until.getTime()) {
      const origFromDay = toUtcYmd(until);
      const origToDay = toUtcYmd(since);
      since = parseYmdUtc(origFromDay, "start") ?? until;
      until = parseYmdUtc(origToDay, "end") ?? since;
    }

    // Clamp span to maxDays so API calls stay safe and fast
    const maxSpanMs = maxDays * MS_PER_DAY;
    if (until.getTime() - since.getTime() > maxSpanMs) {
      since = new Date(until.getTime() - maxSpanMs);
    }

    const sinceDay = toUtcYmd(since);
    const untilDay = toUtcYmd(until);
    const days = Math.max(1, Math.ceil((until.getTime() - since.getTime()) / MS_PER_DAY));
    const hasUpperBound = Boolean(parsedTo);

    const beforeExclusive = addUtcDays(untilDay, 1);
    const gmailQuery = hasUpperBound
      ? `after:${ymdToGmail(sinceDay)} before:${ymdToGmail(beforeExclusive)}`
      : `after:${ymdToGmail(sinceDay)}`;

    return {
      since,
      until,
      sinceIso: since.toISOString(),
      untilIso: until.toISOString(),
      sinceDay,
      untilDay,
      days,
      label: formatShortRangeLabel(sinceDay, untilDay),
      isExplicit: true,
      hasUpperBound,
      gmailQuery,
      spamQuery: `in:spam ${gmailQuery}`,
    };
  }

  // 2. Fixed preset ("1d" .. "90d") or implicit default
  const presetDays =
    range?.preset && range.preset !== "custom"
      ? Number(range.preset.slice(0, -1))
      : defaultDays;
  const days = Math.max(1, Math.min(maxDays, Number.isFinite(presetDays) ? presetDays : defaultDays));
  const until = now;
  const since = new Date(now.getTime() - days * MS_PER_DAY);
  const sinceDay = toUtcYmd(since);
  const untilDay = toUtcYmd(until);
  const gmailQuery = `newer_than:${days}d`;
  const spamDays = hasExplicitInput ? Math.min(days, 30) : Math.min(days, 7);

  return {
    since,
    until,
    sinceIso: since.toISOString(),
    untilIso: until.toISOString(),
    sinceDay,
    untilDay,
    days,
    label: days === 1 ? "last 24h" : `last ${days} days`,
    isExplicit: hasExplicitInput,
    hasUpperBound: false,
    gmailQuery,
    spamQuery: `in:spam newer_than:${spamDays}d`,
  };
}
