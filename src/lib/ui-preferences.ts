// How the app looks, as the browser last chose it: the colour scheme and
// whether the sidebar is collapsed. Both live in cookies, so the server
// renders the right one from the first paint, with no flash and no inline
// script. Read on the server and the client alike.

export const COLOR_SCHEME_COOKIE = "dossier_theme";
export const SIDEBAR_COOKIE = "dossier_sidebar";
export const SURFACE_STYLE_COOKIE = "dossier_surface";

export type ColorScheme = "light" | "dark";
export type SurfaceStyle = "glass" | "solid";

/** The scheme the sidebar's switch chose; undefined follows the system. */
export function parseColorScheme(value: string | undefined): ColorScheme | undefined {
  return value === "light" || value === "dark" ? value : undefined;
}

/** Whether the sidebar was left collapsed. */
export function parseSidebarCollapsed(value: string | undefined): boolean {
  return value === "collapsed";
}

/** Frosted glass over the meadow wallpaper is the default; users can switch to solid anytime. */
export function parseSurfaceStyle(value: string | undefined): SurfaceStyle {
  return value === "solid" ? "solid" : "glass";
}

const YEAR_SECONDS = 365 * 24 * 60 * 60;

/** Remembers a preference for a year, from the browser. */
export function rememberPreference(name: string, value: string): void {
  document.cookie = `${name}=${value}; path=/; max-age=${YEAR_SECONDS}; samesite=lax`;
}
