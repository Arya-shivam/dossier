import "server-only";

import path from "node:path";

import { z } from "zod";

import { isPasswordHash } from "@/lib/auth/password-hash";
import { applyDesktopEnvDefaults } from "@/lib/desktop-bootstrap";

const SECRET_MIN_LENGTH = 32;
const GENERATE_SECRET = "for example the output of `openssl rand -base64 32`";
const HASH_PASSWORD = "Make one with `docker run --rm -it ghcr.io/arya-shivam/dossier hash-password`";

export const AI_PROVIDERS = ["local", "openai", "anthropic", "mistral", "lmstudio", "codex"] as const;
export const JOB_SOURCE_NAMES = ["jsearch", "adzuna", "arbeitsagentur", "off"] as const;
export const PDF_BROWSER_CHANNELS = ["msedge", "chrome", "chromium"] as const;

// An empty value (`DOSSIER_AI_KEY=` in .env) counts as unset.
const unsetIfEmpty = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const required = (name: string, fix: string) =>
  z.preprocess(
    unsetIfEmpty,
    z.string({ error: `${name} is not set. ${fix}` }),
  );

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess(unsetIfEmpty, schema.optional());

const schema = z.object({
  // Never echo the value: it may be the password itself, set by mistake.
  DOSSIER_PASSWORD: required(
    "DOSSIER_PASSWORD",
    `Set it to a hash of the password you want to sign in with. ${HASH_PASSWORD}.`,
  ).pipe(
    z.string().trim().refine(isPasswordHash, {
      error: `DOSSIER_PASSWORD must be a hash of your password, not the password itself. ${HASH_PASSWORD} and set DOSSIER_PASSWORD to what it prints.`,
    }),
  ),
  DOSSIER_SECRET: required(
    "DOSSIER_SECRET",
    `Set it to a random string of at least ${SECRET_MIN_LENGTH} characters, ${GENERATE_SECRET}.`,
  ).pipe(
    z.string().min(SECRET_MIN_LENGTH, {
      error: (issue) =>
        `DOSSIER_SECRET is too short (${String(issue.input).length} characters). Use at least ${SECRET_MIN_LENGTH} random characters, ${GENERATE_SECRET}.`,
    }),
  ),
  DATABASE_URL: required(
    "DATABASE_URL",
    "Set it to your PostgreSQL connection string, e.g. postgresql://user:password@host:5432/dossier.",
  ).pipe(
    // Never echo the value: it contains the database password.
    z.string().regex(/^postgres(ql)?:\/\//, {
      error:
        "DATABASE_URL must be a PostgreSQL connection string starting with postgresql://.",
    }),
  ),
  DOSSIER_DATA_DIR: z
    .preprocess(unsetIfEmpty, z.string().default("/data"))
    .transform((dir) => path.resolve(dir)),
  DOSSIER_BACKUP_RETENTION_DAYS: z
    .preprocess(unsetIfEmpty, z.string().trim().default("14"))
    .pipe(
      z.string().regex(/^\d+$/, {
        error: (issue) =>
          `DOSSIER_BACKUP_RETENTION_DAYS must be a whole number of days (got "${String(issue.input)}").`,
      }),
    )
    .transform(Number)
    .pipe(
      z.number().min(1, {
        error: "DOSSIER_BACKUP_RETENTION_DAYS must be at least 1.",
      }),
    ),
  // The daily usage ping (usage-ping.ts): unset, Dossier asks after
  // sign-in and sends nothing before a yes; on or off answers for good.
  DOSSIER_TELEMETRY: optional(
    z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.enum(["on", "off"], { error: (issue) => `DOSSIER_TELEMETRY must be on or off (got "${String(issue.input)}").` })),
  ),
  DOSSIER_AI_PROVIDER: optional(
    z.enum(AI_PROVIDERS, {
      error: (issue) =>
        `DOSSIER_AI_PROVIDER must be one of ${AI_PROVIDERS.join(", ")} (got "${String(issue.input)}").`,
    }),
  ),
  DOSSIER_AI_URL: optional(
    z.url({
      protocol: /^https?$/,
      error: "DOSSIER_AI_URL must be an http:// or https:// URL.",
    }),
  ),
  DOSSIER_AI_MODEL: optional(z.string()),
  // Never echo the value: it's an API key.
  DOSSIER_AI_KEY: optional(z.string()),
  DOSSIER_AI_TIMEOUT_SECONDS: optional(
    z
      .string()
      .trim()
      .regex(/^\d+$/, {
        error: (issue) =>
          `DOSSIER_AI_TIMEOUT_SECONDS must be a whole number of seconds (got "${String(issue.input)}").`,
      })
      .transform(Number)
      .pipe(z.number().min(5, { error: "DOSSIER_AI_TIMEOUT_SECONDS must be at least 5." })),
  ),
  // Defaults for Settings → Job search (E14-4), until a choice is saved there.
  DOSSIER_JOBS_SOURCE: optional(
    z.enum(JOB_SOURCE_NAMES, {
      error: (issue) => `DOSSIER_JOBS_SOURCE must be one of ${JOB_SOURCE_NAMES.join(", ")} (got "${String(issue.input)}").`,
    }),
  ),
  // Never echo the values: they're API keys.
  MONID_API_KEY: optional(z.string().trim()),
  DOSSIER_JSEARCH_KEY: optional(z.string()),
  DOSSIER_JSEARCH_HOST: optional(
    z.enum(["openwebninja", "rapidapi"], {
      error: (issue) => `DOSSIER_JSEARCH_HOST must be openwebninja or rapidapi (got "${String(issue.input)}").`,
    }),
  ),
  DOSSIER_ADZUNA_APP_ID: optional(z.string()),
  DOSSIER_ADZUNA_KEY: optional(z.string()),
  // Off takes the Bundesagentur für Arbeit out everywhere (#223): it isn't an
  // official API, so a server can choose not to offer it. Unset means on.
  DOSSIER_JOBS_ARBEITSAGENTUR: optional(
    z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.enum(["on", "off"], { error: (issue) => `DOSSIER_JOBS_ARBEITSAGENTUR must be on or off (got "${String(issue.input)}").` })),
  ),
  // Google sign-in for Gmail and Calendar (E15-1): an OAuth client of type
  // "Web application". Settings → Google can save one instead, which wins.
  // Never echo the secret.
  DOSSIER_GOOGLE_CLIENT_ID: optional(z.string().trim()),
  DOSSIER_GOOGLE_CLIENT_SECRET: optional(z.string().trim()),
  // GitHub OAuth app for connecting multiple GitHub accounts. Settings → GitHub can save one instead.
  DOSSIER_GITHUB_CLIENT_ID: optional(z.string().trim()),
  DOSSIER_GITHUB_CLIENT_SECRET: optional(z.string().trim()),
  // Optional TypeSafe AI Jev (System 1 fast classifier) key & model.
  DOSSIER_JEV_API_KEY: optional(z.string().trim()),
  TYPESAFE_API_KEY: optional(z.string().trim()),
  DOSSIER_JEV_MODEL: optional(z.string().trim()),
  // Optional overrides for local Chrome History SQLite DB, Field Theory bookmarks JSONL,
  // and bundled Field Theory CLI script (passed by Dossier Desktop sidecar).
  DOSSIER_CHROME_HISTORY_PATH: optional(z.string().trim()),
  DOSSIER_FIELDTHEORY_PATH: optional(z.string().trim()),
  DOSSIER_FIELDTHEORY_CLI: optional(z.string().trim()),
  // The address Dossier is reached at, e.g. https://dossier.example.com, for
  // Google's redirect. Defaults to the address of the request that connects.
  DOSSIER_PUBLIC_URL: optional(
    z.url({ protocol: /^https?$/, error: "DOSSIER_PUBLIC_URL must be an http:// or https:// URL." }).transform((url) => url.replace(/\/+$/, "")),
  ),
  // For the end-to-end tests only: sends every job source's requests to
  // <url>/<source> instead, where a fake source answers (e2e/fake-jobs.mts).
  DOSSIER_JOBS_TEST_BASE_URL: optional(
    z.url({ protocol: /^https?$/, error: "DOSSIER_JOBS_TEST_BASE_URL must be an http:// or https:// URL." }),
  ),
  // For the end-to-end tests only: sends Google's sign-in, Gmail and Calendar
  // requests to <url>/<host> instead, where a fake Google answers
  // (e2e/fake-google.mts).
  DOSSIER_GOOGLE_TEST_BASE_URL: optional(
    z.url({ protocol: /^https?$/, error: "DOSSIER_GOOGLE_TEST_BASE_URL must be an http:// or https:// URL." }),
  ),
  // For the end-to-end tests only: sends the usage ping to <url> instead of
  // the project's receiver (e2e/fake-jobs.mts answers).
  DOSSIER_USAGE_PING_TEST_URL: optional(
    z.url({ protocol: /^https?$/, error: "DOSSIER_USAGE_PING_TEST_URL must be an http:// or https:// URL." }),
  ),
  // Desktop app runtime mode (Option C / Tauri v2, see docs/desktop-spec/).
  // When set to "1" or "true", DOSSIER_DATA_DIR, DOSSIER_SECRET, and a locked
  // DOSSIER_PASSWORD sentinel are auto-hydrated in applyDesktopEnvDefaults().
  DOSSIER_DESKTOP: optional(
    z
      .string()
      .trim()
      .toLowerCase()
      .pipe(
        z.enum(["1", "true", "0", "false"], {
          error: (issue) => `DOSSIER_DESKTOP must be 1, true, 0, or false (got "${String(issue.input)}").`,
        }),
      )
      .transform((value) => value === "1" || value === "true"),
  ),
  // Never echo the value: single-use 256-bit launch nonce from Tauri shell.
  DOSSIER_DESKTOP_LAUNCH_TOKEN: optional(
    z.string().trim().min(SECRET_MIN_LENGTH, {
      error: () => `DOSSIER_DESKTOP_LAUNCH_TOKEN must be at least ${SECRET_MIN_LENGTH} characters.`,
    }),
  ),
  // Loopback control server port & bearer token from Tauri supervisor (ADR-019).
  DOSSIER_DESKTOP_CONTROL_PORT: optional(
    z
      .string()
      .trim()
      .regex(/^\d+$/, { error: "DOSSIER_DESKTOP_CONTROL_PORT must be a TCP port number." })
      .transform(Number)
      .pipe(z.number().int().min(1).max(65535)),
  ),
  DOSSIER_DESKTOP_CONTROL_TOKEN: optional(
    z.string().trim().min(SECRET_MIN_LENGTH, {
      error: () => `DOSSIER_DESKTOP_CONTROL_TOKEN must be at least ${SECRET_MIN_LENGTH} characters.`,
    }),
  ),
  // Optional overrides for the headless browser used by PDF rendering (ADR-004).
  DOSSIER_CHROME_EXECUTABLE: optional(z.string().trim()),
  DOSSIER_PDF_CHANNEL: optional(
    z
      .string()
      .trim()
      .toLowerCase()
      .pipe(
        z.enum(PDF_BROWSER_CHANNELS, {
          error: (issue) =>
            `DOSSIER_PDF_CHANNEL must be one of ${PDF_BROWSER_CHANNELS.join(", ")} (got "${String(issue.input)}").`,
        }),
      ),
  ),
  // For the end-to-end tests only: asks <url> for the latest release instead
  // of GitHub's API (e2e/fake-jobs.mts answers).
  DOSSIER_UPDATES_TEST_BASE_URL: optional(
    z.url({ protocol: /^https?$/, error: "DOSSIER_UPDATES_TEST_BASE_URL must be an http:// or https:// URL." }),
  ),
}).check((context) => {
  if (context.value.DOSSIER_JOBS_SOURCE === "arbeitsagentur" && context.value.DOSSIER_JOBS_ARBEITSAGENTUR === "off") {
    context.issues.push({
      code: "custom",
      input: context.value,
      message: "DOSSIER_JOBS_SOURCE is arbeitsagentur, but DOSSIER_JOBS_ARBEITSAGENTUR is off. Choose another source, or remove one of the two.",
    });
  }
});

export type Env = z.infer<typeof schema>;

/** Thrown when the environment is invalid; `problems` has one message per variable. */
export class EnvError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid environment:\n${problems.join("\n")}`);
    this.name = "EnvError";
  }
}

/** Validates the environment. Messages name the variable and how to fix it, never its value. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const hydrated = applyDesktopEnvDefaults(source);
  const result = schema.safeParse(hydrated);
  if (!result.success) {
    throw new EnvError(result.error.issues.map((issue) => issue.message));
  }
  return result.data;
}

let cached: Env | undefined;

function load(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}

/**
 * The validated environment. It's parsed on first use rather than on import,
 * so `next build` works without the secrets; `checkEnvOnStartup()` makes sure
 * a running server has them.
 */
export const env: Readonly<Env> = new Proxy({} as Env, {
  get: (_, key) => load()[key as keyof Env],
});

/** Called once from `register()` in instrumentation.ts: stops the server if the environment is invalid. */
export function checkEnvOnStartup(): void {
  try {
    load();
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    for (const problem of error.problems) {
      console.error(`Dossier can't start: ${problem}`);
    }
    process.exit(1);
  }
}
