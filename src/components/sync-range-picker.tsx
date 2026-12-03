"use client";

import { Calendar } from "lucide-react";

import { cn } from "@/lib/cn";
import {
  SYNC_RANGE_PRESET_OPTIONS,
  toLocalYmd,
  type SyncRangeInput,
  type SyncRangePreset,
} from "@/lib/sync-range";

function defaultCustomDates(): { fromDate: string; toDate: string } {
  const now = new Date();
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  return { fromDate: toLocalYmd(weekAgo), toDate: toLocalYmd(now) };
}

/**
 * Compact, reusable date/range selector used next to sync buttons across Dossier
 * (Inbox, GitHub Work, Chrome Learning, X Bookmarks, Morning Briefing, Outreach, Settings).
 */
export function SyncRangePicker({
  value,
  onChange,
  disabled,
  size = "md",
  ariaLabel = "Sync date range",
  className,
}: {
  value: SyncRangeInput;
  onChange: (next: SyncRangeInput) => void;
  disabled?: boolean;
  size?: "sm" | "md";
  ariaLabel?: string;
  className?: string;
}) {
  const preset: SyncRangePreset = value.preset ?? "7d";
  const isCustom = preset === "custom";
  const today = toLocalYmd(new Date());

  const heightClass = size === "sm" ? "h-[30px] text-xs" : "h-[34px] text-control";

  const handlePresetChange = (nextPreset: SyncRangePreset) => {
    if (nextPreset === "custom") {
      const defaults = defaultCustomDates();
      onChange({
        preset: "custom",
        fromDate: value.fromDate ?? defaults.fromDate,
        toDate: value.toDate ?? defaults.toDate,
      });
    } else {
      onChange({ preset: nextPreset });
    }
  };

  return (
    <div className={cn("inline-flex flex-wrap items-center gap-1.5", className)}>
      <div className="relative inline-flex items-center">
        <Calendar
          size={size === "sm" ? 12 : 13}
          aria-hidden="true"
          className="pointer-events-none absolute left-2.5 text-muted"
        />
        <select
          aria-label={ariaLabel}
          value={preset}
          disabled={disabled}
          onChange={(event) => handlePresetChange(event.target.value as SyncRangePreset)}
          className={cn(
            "cursor-pointer appearance-none rounded-control border border-line-input bg-input pr-7 pl-7 font-medium text-ink transition-colors hover:bg-hover focus:outline-none focus:ring-2 focus:ring-ink/20 disabled:cursor-not-allowed disabled:opacity-60",
            heightClass,
          )}
        >
          {SYNC_RANGE_PRESET_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-2 text-[10px] text-muted"
        >
          ▾
        </span>
      </div>

      {isCustom && (
        <div className="inline-flex items-center gap-1">
          <input
            type="date"
            aria-label="Sync start date"
            value={value.fromDate ?? ""}
            max={value.toDate || today}
            disabled={disabled}
            onChange={(event) =>
              onChange({
                preset: "custom",
                fromDate: event.target.value || undefined,
                toDate: value.toDate,
              })
            }
            className={cn(
              "rounded-control border border-line-input bg-input px-2 text-ink focus:outline-none focus:ring-2 focus:ring-ink/20 disabled:opacity-60",
              heightClass,
            )}
          />
          <span className="text-xs text-muted">to</span>
          <input
            type="date"
            aria-label="Sync end date"
            value={value.toDate ?? ""}
            min={value.fromDate || undefined}
            max={today}
            disabled={disabled}
            onChange={(event) =>
              onChange({
                preset: "custom",
                fromDate: value.fromDate,
                toDate: event.target.value || undefined,
              })
            }
            className={cn(
              "rounded-control border border-line-input bg-input px-2 text-ink focus:outline-none focus:ring-2 focus:ring-ink/20 disabled:opacity-60",
              heightClass,
            )}
          />
        </div>
      )}
    </div>
  );
}
