"use client";

import { Layers, Sparkles } from "lucide-react";
import { useSyncExternalStore } from "react";

import { cn } from "@/lib/cn";
import { rememberPreference, SURFACE_STYLE_COOKIE, type SurfaceStyle } from "@/lib/ui-preferences";

import { useSidebarCollapsed } from "./sidebar-frame";

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function currentSurface(): SurfaceStyle {
  return document.documentElement.dataset.surface === "solid" ? "solid" : "glass";
}

/**
 * Sidebar toggle between frosted glass over the meadow wallpaper (default)
 * and the minimal solid surface. Persisted in a cookie for zero-flash SSR.
 */
export function SurfaceToggle({ serverSurface = "glass" }: { serverSurface?: SurfaceStyle }) {
  const collapsed = useSidebarCollapsed();
  const surface = useSyncExternalStore(subscribe, currentSurface, () => serverSurface);
  const next: SurfaceStyle = surface === "glass" ? "solid" : "glass";
  const label = next === "solid" ? "Solid mode" : "Glass mode";
  const Icon = next === "solid" ? Layers : Sparkles;

  const toggle = () => {
    document.documentElement.dataset.surface = next;
    rememberPreference(SURFACE_STYLE_COOKIE, next);
    listeners.forEach((listener) => listener());
  };

  return (
    <button
      type="button"
      onClick={toggle}
      title={collapsed ? label : undefined}
      className={cn(
        "flex w-full items-center gap-1.5 rounded-control px-3 py-1.5 text-left text-sm font-medium text-muted hover:bg-hover hover:text-ink motion-safe:transition-colors",
        collapsed && "justify-center px-1.5",
      )}
    >
      <Icon size={16} aria-hidden="true" className="shrink-0" />
      <span className={cn(collapsed && "sr-only")}>{label}</span>
    </button>
  );
}
