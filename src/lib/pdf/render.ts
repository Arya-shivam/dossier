import "server-only";

import { chromium, type Browser, type LaunchOptions } from "playwright-core";

import { isDesktopMode } from "@/lib/desktop-bootstrap";

import { PRINT_TOKEN_HEADER, signPrintToken } from "./print-token";

// PDFs are printed by headless Chromium (or system Edge/Chrome on desktop)
// from the app's own print pages, so they match the preview (RES-5, RES-7,
// ADR-004). One browser is shared by every render and relaunched if it
// crashes; a few pages print at once and the rest wait their turn. After a
// while without renders the browser closes to give its memory back, and the
// next render starts it again.

/**
 * Pages printed at the same time; the rest queue. Measured with 2 vCPUs and
 * 1 GB (E11-6): a render takes about 0.25 s, so more at once only shares the
 * CPU; six requested together finish in 1.4 s at a peak of 520 MB.
 */
export const MAX_CONCURRENT_RENDERS = 2;
/** Close the browser after this long without a render. */
const IDLE_MS = 5 * 60_000;
const NAVIGATION_TIMEOUT_MS = 20_000;
// Docker gives /dev/shm only 64 MB; harmless on desktop.
const BASE_ARGS = ["--disable-dev-shm-usage"];

export type BrowserLaunchCandidate = {
  label: string;
  options: LaunchOptions;
};

type Pool = {
  browser: Promise<Browser> | null;
  active: number;
  queue: (() => void)[];
  idleTimer: ReturnType<typeof setTimeout> | null;
};

// Kept on globalThis so the dev server's hot reloads don't leak browsers.
const globalForPdf = globalThis as unknown as { pdfPool?: Pool };
const pool: Pool = (globalForPdf.pdfPool ??= { browser: null, active: 0, queue: [], idleTimer: null });

/** Where the app itself is listening, for Chromium to open print pages. */
function appOrigin(): string {
  return `http://localhost:${process.env.PORT ?? 3000}`;
}

/**
 * Builds the ordered list of Chromium-compatible browsers to try (ADR-004):
 * 1. Explicit `DOSSIER_CHROME_EXECUTABLE` path
 * 2. Explicit `DOSSIER_PDF_CHANNEL` (`msedge` | `chrome` | `chromium`)
 * 3. Desktop mode (`DOSSIER_DESKTOP=1`): system Edge/Chrome first (saves ~150 MB
 *    from the desktop installer), then bundled Playwright Chromium as fallback
 * 4. Standard web/Docker mode: bundled Playwright Chromium first (100% backward
 *    compatible), then system Edge/Chrome as fallback
 */
export function resolveLaunchCandidates(
  source: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): BrowserLaunchCandidate[] {
  const executablePath = source.DOSSIER_CHROME_EXECUTABLE?.trim();
  if (executablePath) {
    return [{ label: `executable (${executablePath})`, options: { args: BASE_ARGS, executablePath } }];
  }

  const explicitChannel = source.DOSSIER_PDF_CHANNEL?.trim().toLowerCase();
  if (explicitChannel === "msedge" || explicitChannel === "chrome" || explicitChannel === "chromium") {
    return [
      {
        label: `channel:${explicitChannel}`,
        options: explicitChannel === "chromium" ? { args: BASE_ARGS } : { args: BASE_ARGS, channel: explicitChannel },
      },
    ];
  }

  const msedge: BrowserLaunchCandidate = { label: "system Microsoft Edge", options: { args: BASE_ARGS, channel: "msedge" } };
  const chrome: BrowserLaunchCandidate = { label: "system Google Chrome", options: { args: BASE_ARGS, channel: "chrome" } };
  const bundled: BrowserLaunchCandidate = { label: "bundled Playwright Chromium", options: { args: BASE_ARGS } };

  if (isDesktopMode(source)) {
    return platform === "win32" ? [msedge, chrome, bundled] : [chrome, msedge, bundled];
  }
  return platform === "win32" ? [bundled, msedge, chrome] : [bundled, chrome, msedge];
}

async function launchBrowser(): Promise<Browser> {
  const candidates = resolveLaunchCandidates();
  const failures: string[] = [];

  for (const candidate of candidates) {
    try {
      return await chromium.launch(candidate.options);
    } catch (error) {
      const detail = error instanceof Error ? error.message.split("\n")[0] : String(error);
      failures.push(`${candidate.label}: ${detail}`);
    }
  }

  throw new Error(
    `Dossier could not start a browser for PDF export (tried ${failures.join("; ")}). ` +
      `Install Microsoft Edge or Google Chrome, or set DOSSIER_CHROME_EXECUTABLE.`,
  );
}

function browser(): Promise<Browser> {
  if (!pool.browser) {
    const launching = launchBrowser().then((launched) => {
      // A crashed or closed browser is replaced on the next render.
      launched.on("disconnected", () => {
        if (pool.browser === launching) pool.browser = null;
      });
      return launched;
    });
    launching.catch(() => {
      if (pool.browser === launching) pool.browser = null;
    });
    pool.browser = launching;
  }
  return pool.browser;
}

async function acquire(): Promise<void> {
  if (pool.idleTimer) clearTimeout(pool.idleTimer);
  pool.idleTimer = null;
  if (pool.active < MAX_CONCURRENT_RENDERS) {
    pool.active += 1;
    return;
  }
  // The slot is handed over by release(), so `active` stays the same.
  await new Promise<void>((resolve) => pool.queue.push(resolve));
}

function release(): void {
  const next = pool.queue.shift();
  if (next) return next();
  pool.active -= 1;
  if (pool.active === 0) {
    pool.idleTimer = setTimeout(() => {
      const closing = pool.browser;
      pool.browser = null;
      void closing?.then((open) => open.close()).catch(() => {});
    }, IDLE_MS);
    pool.idleTimer.unref?.();
  }
}

/**
 * Prints an app page (e.g. "/print/base") to a PDF at the page size its
 * print CSS sets. Chromium may only talk to the app: anything else is
 * blocked, so fonts come from the bundle and nothing leaves the server.
 */
export async function renderPdf(path: string): Promise<Uint8Array> {
  await acquire();
  try {
    const origin = appOrigin();
    const context = await (await browser()).newContext({
      extraHTTPHeaders: { [PRINT_TOKEN_HEADER]: await signPrintToken(path) },
    });
    try {
      await context.route("**/*", (route) =>
        new URL(route.request().url()).origin === origin ? route.continue() : route.abort("blockedbyclient"),
      );
      const page = await context.newPage();
      const response = await page.goto(`${origin}${path}`, { waitUntil: "load", timeout: NAVIGATION_TIMEOUT_MS });
      if (!response?.ok()) throw new Error(`The print page ${path} answered ${response?.status() ?? "nothing"}.`);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      return await page.pdf({ preferCSSPageSize: true, printBackground: true });
    } finally {
      await context.close();
    }
  } finally {
    release();
  }
}
