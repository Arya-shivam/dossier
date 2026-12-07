import type { ReactNode } from "react";

/**
 * Route-transition wrapper for signed-in screens.
 * Remounts on sidebar route changes so each screen fades in smoothly via
 * opacity only (never transform, preserving sticky PageBar geometry and
 * preventing any horizontal or vertical layout shift).
 */
export default function AppRouteTemplate({ children }: { children: ReactNode }) {
  return <div className="almanac-route-enter flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>;
}
