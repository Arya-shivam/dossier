"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { cn } from "@/lib/cn";
import { isCurrent, NAV } from "@/lib/nav";

import { useSidebarCollapsed } from "./sidebar-frame";

/** The sidebar's navigation, with the current section highlighted in BoardUI royal blue. */
export function NavLinks({ counts }: { counts?: Record<string, number> } = {}) {
  const pathname = usePathname();
  const collapsed = useSidebarCollapsed();
  return (
    <nav aria-label="Main" className="flex flex-1 flex-col gap-1">
      {NAV.map(({ label, items }, index) => (
        <div
          key={label ?? index}
          className={cn(
            "flex flex-col gap-0.5",
            index === NAV.length - 1 && cn("mt-auto pt-2", collapsed ? "border-t border-line" : ""),
          )}
        >
          {label &&
            (collapsed ? (
              <div aria-hidden="true" className="mx-2 my-2 h-px bg-line" />
            ) : (
              <div className="mt-2.5 mb-1 px-2.5 text-[11px] font-medium tracking-[0.02em] text-faint">
                {label}
              </div>
            ))}
          {items.map((item) => {
            const { href, label, icon: Icon } = item;
            const active = isCurrent(item, pathname);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                title={collapsed ? label : undefined}
                className={cn(
                  "flex items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-[13.5px] font-medium motion-safe:transition-colors",
                  collapsed && "relative justify-center px-1.5",
                  active
                    ? "bg-nav-active text-white shadow-cta hover:bg-primary-hover hover:text-white"
                    : "text-muted hover:bg-hover hover:text-ink",
                )}
              >
                <Icon size={16} strokeWidth={active ? 2 : 1.75} aria-hidden="true" className="shrink-0" />
                <span className={cn("truncate", collapsed && "sr-only")}>{label}</span>
                {counts?.[href] ? (
                  <span
                    className={cn(
                      "ml-auto rounded-full px-2 py-0.5 text-[11px] leading-none font-semibold tabular-nums",
                      active ? "bg-white/20 text-white" : "bg-primary/12 text-primary-text",
                      collapsed && "absolute top-0.5 right-0.5 ml-0 bg-primary px-1 text-[10px] text-white",
                    )}
                  >
                    {counts[href]}
                    <span className="sr-only"> waiting</span>
                  </span>
                ) : null}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
