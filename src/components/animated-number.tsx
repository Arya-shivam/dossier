"use client";

import { useEffect, useState } from "react";

/**
 * Counts a numeric KPI (or percentage string like "64%") smoothly from 0 to its
 * target value on mount. SSR renders the exact final value (zero SEO/hydration
 * mismatch), and `prefers-reduced-motion: reduce` skips animation entirely.
 */
export function AnimatedNumber({ value, duration = 520 }: { value: number | string; duration?: number }) {
  const parsed =
    typeof value === "number"
      ? { target: value, suffix: "" }
      : typeof value === "string" && /^\d+%$/.test(value.trim())
        ? { target: Number.parseInt(value, 10), suffix: "%" }
        : null;

  const [display, setDisplay] = useState<string>(String(value));

  useEffect(() => {
    if (!parsed || parsed.target <= 0) {
      setDisplay(String(value));
      return;
    }
    if (
      typeof window === "undefined" ||
      typeof window.requestAnimationFrame !== "function" ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      setDisplay(String(value));
      return;
    }

    let raf = 0;
    const start = performance.now();
    const { target, suffix } = parsed;
    setDisplay(`0${suffix}`);

    const tick = (now: number) => {
      const elapsed = now - start;
      const progress = Math.min(1, elapsed / duration);
      // Ease-out cubic for a snappy, natural deceleration into the final number.
      const eased = 1 - (1 - progress) ** 3;
      const current = Math.round(eased * target);
      setDisplay(`${current}${suffix}`);
      if (progress < 1) {
        raf = window.requestAnimationFrame(tick);
      }
    };

    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [value, duration]);

  return <>{display}</>;
}
