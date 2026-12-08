"use client";

import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { createContext, use, useState, useSyncExternalStore, type ReactNode } from "react";

import { cn } from "@/lib/cn";
import { rememberPreference, SIDEBAR_COOKIE } from "@/lib/ui-preferences";

const CollapsedContext = createContext<{ collapsed: boolean; expand: () => void }>({ collapsed: false, expand: () => {} });

const PHONE = "(max-width: 767px)";
const watchPhone = (changed: () => void) => {
  const query = window.matchMedia?.(PHONE);
  query?.addEventListener("change", changed);
  return () => query?.removeEventListener("change", changed);
};
const onPhone = () => window.matchMedia?.(PHONE).matches ?? false;

/** Whether the sidebar is collapsed to its icons, for the parts that need more than CSS. */
export function useSidebarCollapsed(): boolean {
  return use(CollapsedContext).collapsed;
}

/** Opens a collapsed sidebar, for a part that needs its full width (the update notice). */
export function useExpandSidebar(): () => void {
  return use(CollapsedContext).expand;
}

/**
 * The sidebar's frame, collapsible to a strip of icons.
 * The choice is kept in a cookie, so the server renders the next page the
 * same way. Inside, `group-data-collapsed/sidebar:` variants hide what
 * doesn't fit, so the server-rendered parts need no state of their own.
 */
export function SidebarFrame({
  initialCollapsed,
  brand,
  children,
}: {
  initialCollapsed: boolean;
  /** The logo, which the expand button replaces on hover while collapsed. */
  brand: ReactNode;
  children: ReactNode;
}) {
  const [chosen, setCollapsed] = useState(initialCollapsed);
  // A phone has no room for the full sidebar, whatever was chosen on a wider window.
  const phone = useSyncExternalStore(watchPhone, onPhone, () => false);
  const collapsed = phone || chosen;
  const change = (next: boolean) => {
    setCollapsed(next);
    rememberPreference(SIDEBAR_COOKIE, next ? "collapsed" : "expanded");
  };
  const toggle = () => change(!collapsed);
  const Icon = collapsed ? PanelLeftOpen : PanelLeftClose;

  return (
    <CollapsedContext value={{ collapsed, expand: () => change(false) }}>
      <div className="almanac-sidebar-wrap shrink-0 p-2.5 pr-0 sm:p-3 sm:pr-0">
        <aside
          data-collapsed={collapsed || undefined}
          className={cn(
            "almanac-sidebar group/sidebar sticky top-0 flex h-full shrink-0 flex-col self-start overflow-x-hidden overflow-y-auto rounded-panel border border-line-card bg-sidebar scrollbar-subtle motion-safe:transition-[width] motion-safe:duration-200",
            collapsed ? "w-[58px]" : "w-[248px]",
          )}
        >
          <div
            className={cn(
              "group/header relative flex items-center gap-2.5",
              collapsed ? "justify-center px-1.5 py-3.5" : "px-3.5 pt-3.5 pb-2.5",
            )}
          >
            <div
              className={cn(
                "flex min-w-0 flex-1 items-center gap-2.5",
                // Collapsed, the logo and the expand button share one slot.
                collapsed &&
                  "flex-none group-hover/header:opacity-0 group-has-[button:focus-visible]/header:opacity-0 motion-safe:transition-opacity",
              )}
            >
              {brand}
            </div>
            <button
              type="button"
              hidden={phone}
              onClick={toggle}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              className={cn(
                "grid size-7 shrink-0 place-items-center rounded-[8px] text-muted hover:bg-hover hover:text-ink",
                collapsed &&
                  "absolute inset-0 m-auto size-8 bg-card-inner opacity-0 shadow-raised group-hover/header:opacity-100 focus-visible:opacity-100 motion-safe:transition-opacity",
              )}
            >
              <Icon size={15} aria-hidden="true" />
            </button>
          </div>
          {children}
        </aside>
      </div>
    </CollapsedContext>
  );
}
