import { cn } from "@/lib/cn";

/** Almanac's "A" mark, matching src/app/icon.svg, in the primary colours so it adapts to light and dark themes. Decorative: put the name next to it. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className={cn("size-8 shrink-0", className)}>
      <rect width="64" height="64" rx="14.08" className="fill-primary" />
      <path
        className="fill-on-primary"
        fillRule="evenodd"
        d="M30.4 13H33.6L48.5 48.2L52 48.6V51H38.5V48.6L41.8 48.2L38.4 40H23.8L20.4 48.2L24.2 48.6V51H12V48.6L15.5 48.2L30.4 13ZM31.1 21.8L25 36.8H37.1L31.1 21.8Z"
      />
    </svg>
  );
}
