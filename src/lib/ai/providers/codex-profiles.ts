import "server-only";

import { readdir, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { CodexProfileInfo } from "../codex-options";

export const FALLBACK_CODEX_MODELS = ["gpt-6-luna", "gpt-6.2-sol", "gpt-6.1-sol", "gpt-5.6-luna"] as const;

export function defaultCodexHome(): string {
  return process.env.CODEX_HOME?.trim() || path.join(os.homedir(), ".codex");
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length < 2 || !parts[1]) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function readDefaultModelFromConfig(codexDir: string): Promise<string> {
  try {
    const raw = await readFile(/*turbopackIgnore: true*/ path.join(codexDir, "config.toml"), "utf8");
    const match = /^\s*model\s*=\s*"([^"]+)"/m.exec(raw);
    return match?.[1]?.trim() || "";
  } catch {
    return "";
  }
}

/**
 * Discovers signed-in local Codex CLI profiles under the user's home directory
 * (e.g. `~/.codex`, `~/.codex-work`) by reading only non-secret identity metadata
 * (email, plan, accountId) from `auth.json` and default model from `config.toml`.
 */
export async function listCodexProfiles(): Promise<CodexProfileInfo[]> {
  const home = os.homedir();
  let entries: string[];
  try {
    entries = await readdir(/*turbopackIgnore: true*/ home);
  } catch {
    return [];
  }

  const candidates = entries
    .filter((name) => /^\.codex/i.test(name))
    .sort((a, b) => {
      if (a === ".codex") return -1;
      if (b === ".codex") return 1;
      return a.localeCompare(b);
    });

  const profiles: CodexProfileInfo[] = [];
  for (const name of candidates) {
    const dir = path.join(home, name);
    const authPath = path.join(dir, "auth.json");
    try {
      await stat(/*turbopackIgnore: true*/ authPath);
      const raw = await readFile(/*turbopackIgnore: true*/ authPath, "utf8");
      const parsed = JSON.parse(raw) as {
        auth_mode?: string;
        tokens?: { id_token?: string; account_id?: string };
      };
      const payload = parsed.tokens?.id_token ? decodeJwtPayload(parsed.tokens.id_token) : null;
      const authClaims = (payload?.["https://api.openai.com/auth"] as Record<string, unknown> | undefined) ?? {};
      const email = typeof payload?.email === "string" ? payload.email : "";
      const plan = typeof authClaims.chatgpt_plan_type === "string" ? authClaims.chatgpt_plan_type : parsed.auth_mode ?? "";
      const accountId =
        parsed.tokens?.account_id ||
        (typeof authClaims.chatgpt_account_id === "string" ? authClaims.chatgpt_account_id : "");
      const defaultModel = await readDefaultModelFromConfig(dir);

      const planBadge = plan ? ` (${plan.charAt(0).toUpperCase()}${plan.slice(1)})` : "";
      const label = email ? `${email}${planBadge} — ${name}` : `${name}${planBadge}`;
      profiles.push({ dir, name, email, plan, accountId, defaultModel, label });
    } catch {
      continue;
    }
  }

  return profiles;
}

/** Reads available model slugs from Codex's local `models_cache.json`. */
export async function readCodexModels(codexHome?: string | null): Promise<string[]> {
  const pathsToTry = [
    codexHome?.trim() ? path.join(codexHome.trim(), "models_cache.json") : null,
    path.join(defaultCodexHome(), "models_cache.json"),
    path.join(os.homedir(), ".codex", "models_cache.json"),
  ].filter((p): p is string => Boolean(p));

  const seen = new Set<string>();
  const models: string[] = [];

  for (const cachePath of [...new Set(pathsToTry)]) {
    try {
      const raw = await readFile(/*turbopackIgnore: true*/ cachePath, "utf8");
      const parsed = JSON.parse(raw) as { models?: Array<{ slug?: string; id?: string } | string> };
      for (const entry of parsed.models ?? []) {
        const slug = typeof entry === "string" ? entry : entry.slug || entry.id || "";
        if (slug && slug !== "codex-auto-review" && !seen.has(slug)) {
          seen.add(slug);
          models.push(slug);
        }
      }
      if (models.length > 0) break;
    } catch {
      continue;
    }
  }

  if (models.length === 0) {
    return [...FALLBACK_CODEX_MODELS];
  }
  return models;
}
