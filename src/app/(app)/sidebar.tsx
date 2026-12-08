import { LogOut, Search } from "lucide-react";
import Link from "next/link";

import { BrandMark } from "@/components/brand-mark";
import { signOut } from "@/lib/auth/actions";
import type { Release } from "@/lib/releases";
import type { ColorScheme } from "@/lib/ui-preferences";

import { NavLinks } from "./nav-links";
import { RepositoryLink } from "./repository-link";
import { SidebarFrame } from "./sidebar-frame";
import { ThemeToggle } from "./theme-toggle";
import { DesktopUpdateButton } from "./update-button";
import { UpdateNotice } from "./update-notice";

/** Up to two initials for the avatar, e.g. "Jane Doe" → "JD". */
function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return parts.slice(0, 2).map((part) => part[0]!.toUpperCase()).join("") || "?";
}

/**
 * The signed-in floating sidebar (BoardUI style): workspace header, quick search
 * trigger, royal-blue active navigation, utility controls, and compact profile card.
 */
export function Sidebar({
  userName,
  update,
  currentVersion,
  collapsed,
  colorScheme,
  counts,
  desktopMode = false,
}: {
  userName: string;
  update: Release | null;
  currentVersion: string;
  /** Collapsed to its icons, as last left. */
  collapsed: boolean;
  /** The scheme the switch chose last, if any. */
  colorScheme?: ColorScheme;
  /** Badges by nav item, e.g. replies waiting in the inbox. */
  counts?: Record<string, number>;
  /** Desktop mode: show in-app auto-updater and hide redundant Sign out button. */
  desktopMode?: boolean;
}) {
  return (
    <SidebarFrame
      initialCollapsed={collapsed}
      brand={
        <>
          <BrandMark className="size-7" />
          <div className="flex min-w-0 flex-col group-data-collapsed/sidebar:hidden">
            <span className="truncate text-[15px] leading-tight font-semibold tracking-[-0.02em] text-ink">Almanac</span>
            <span className="truncate text-[11px] text-muted">Daily workspace</span>
          </div>
        </>
      }
    >
      {/* Quick Search bar inspired by BoardUI */}
      <div className="px-3 pb-2 group-data-collapsed/sidebar:px-2">
        <Link
          href="/applications"
          title="Quick Search"
          className="flex items-center gap-2 rounded-control border border-line-card bg-hover/70 px-2.5 py-2 text-[13px] text-muted hover:border-line-strong hover:bg-card-inner hover:text-ink group-data-collapsed/sidebar:justify-center group-data-collapsed/sidebar:px-0"
        >
          <Search size={14} aria-hidden="true" className="shrink-0 text-muted" />
          <span className="flex-1 truncate group-data-collapsed/sidebar:hidden">Quick Search</span>
          <kbd className="rounded-[5px] bg-card-inner px-1.5 py-0.5 font-sans text-[10px] font-medium text-muted shadow-raised group-data-collapsed/sidebar:hidden">
            ⌘K
          </kbd>
        </Link>
      </div>

      <div className="flex flex-1 flex-col gap-1 px-2.5 py-1 group-data-collapsed/sidebar:px-1.5">
        <NavLinks counts={counts} />
      </div>

      {!desktopMode && update && (
        <div className="px-2.5 pb-2 group-data-collapsed/sidebar:px-1.5">
          <UpdateNotice release={update} currentVersion={currentVersion} />
        </div>
      )}

      <div className="flex flex-col gap-0.5 border-t border-line px-2.5 py-2 group-data-collapsed/sidebar:px-1.5">
        {desktopMode && <DesktopUpdateButton currentVersion={currentVersion} initialUpdate={update} />}
        <RepositoryLink />
        <ThemeToggle serverScheme={colorScheme} />
      </div>

      {/* BoardUI bottom workspace / profile card */}
      <div className="p-2.5 pt-1 group-data-collapsed/sidebar:px-1.5">
        <div className="flex items-center gap-2.5 rounded-[12px] border border-line-card bg-card-inner px-2.5 py-2 shadow-raised group-data-collapsed/sidebar:flex-col group-data-collapsed/sidebar:border-0 group-data-collapsed/sidebar:bg-transparent group-data-collapsed/sidebar:px-0 group-data-collapsed/sidebar:shadow-none">
          <span
            aria-hidden="true"
            title={userName}
            className="grid size-8 shrink-0 place-items-center rounded-[9px] bg-primary text-[11px] font-semibold text-on-primary shadow-cta"
          >
            {initials(userName)}
          </span>
          <span className="flex min-w-0 flex-1 flex-col group-data-collapsed/sidebar:hidden">
            <span className="truncate text-[13px] font-semibold text-ink">{userName}</span>
            <span className="truncate text-[11px] text-muted">Almanac v{currentVersion}</span>
          </span>
          {!desktopMode && (
            <form action={signOut}>
              <button
                type="submit"
                aria-label="Sign out"
                title="Sign out"
                className="grid size-7 place-items-center rounded-[8px] text-muted hover:bg-hover hover:text-ink"
              >
                <LogOut size={14} aria-hidden="true" />
              </button>
            </form>
          )}
        </div>
      </div>
    </SidebarFrame>
  );
}
