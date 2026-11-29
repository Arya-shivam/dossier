import "server-only";

import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";

import { WorkArea } from "@/generated/prisma/enums";
import { env, type Env } from "@/lib/env";
import { deriveKey } from "@/lib/keys";
import { prisma } from "@/lib/prisma";
import { decryptSecret, encryptSecret, GITHUB_CLIENT_SECRET, GITHUB_TOKEN, SecretUnreadable } from "@/lib/secrets";
import type { SettingsData } from "@/lib/settings";
import { loadSettings } from "@/lib/settings-data";

export const GITHUB_CALLBACK_PATH = "/api/github/callback";
export const GITHUB_SCOPES = "read:user repo";

export type GitHubClientPartState = "set" | "env" | "none" | "unreadable";

export type GitHubClientConfig = {
  client: { id: string; secret: string } | null;
  id: string;
  idState: GitHubClientPartState;
  secretState: GitHubClientPartState;
};

type SavedGitHubClient = Pick<SettingsData, "githubClientId" | "githubClientSecretEnc">;
type EnvGitHubClient = Pick<Env, "DOSSIER_GITHUB_CLIENT_ID" | "DOSSIER_GITHUB_CLIENT_SECRET">;

export function resolveGitHubClient(saved: SavedGitHubClient, source: EnvGitHubClient, secret?: string): GitHubClientConfig {
  const fromEnvId = source.DOSSIER_GITHUB_CLIENT_ID || undefined;
  const id = saved.githubClientId ?? fromEnvId ?? "";
  const idState: GitHubClientPartState = saved.githubClientId ? "set" : fromEnvId ? "env" : "none";
  let clientSecret: string | null = null;
  let secretState: GitHubClientPartState = "none";
  if (saved.githubClientSecretEnc) {
    try {
      clientSecret = decryptSecret(GITHUB_CLIENT_SECRET, saved.githubClientSecretEnc, secret);
      secretState = "set";
    } catch (error) {
      if (!(error instanceof SecretUnreadable)) throw error;
      secretState = "unreadable";
    }
  } else if (source.DOSSIER_GITHUB_CLIENT_SECRET) {
    clientSecret = source.DOSSIER_GITHUB_CLIENT_SECRET;
    secretState = "env";
  }
  return { client: id && clientSecret ? { id, secret: clientSecret } : null, id, idState, secretState };
}

export async function loadGitHubClientConfig(): Promise<GitHubClientConfig> {
  return resolveGitHubClient(await loadSettings(), env);
}

export function githubRedirectUri(origin: string): string {
  return `${env.DOSSIER_PUBLIC_URL ?? origin}${GITHUB_CALLBACK_PATH}`;
}

const STATE_AUDIENCE = "dossier-github-oauth";

export async function signGitHubState(area: WorkArea, secret?: string): Promise<string> {
  return new SignJWT({ area })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(STATE_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(deriveKey("oauth-state", secret));
}

export async function verifyGitHubState(state: string | null, secret?: string): Promise<{ area: WorkArea } | null> {
  if (!state) return null;
  try {
    const { payload } = await jwtVerify(state, deriveKey("oauth-state", secret), {
      audience: STATE_AUDIENCE,
      algorithms: ["HS256"],
    });
    const area = payload.area === WorkArea.OFFICE ? WorkArea.OFFICE : WorkArea.PERSONAL;
    return { area };
  } catch {
    return null;
  }
}

export function githubAuthorizeUrl({ clientId, redirect, state }: { clientId: string; redirect: string; state: string }): string {
  const url = new URL("https://github.com/login/oauth/authorize");
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirect,
    scope: GITHUB_SCOPES,
    state,
    prompt: "select_account",
  }).toString();
  return url.toString();
}

const tokenSchema = z.object({
  access_token: z.string().min(1),
  scope: z.string().default(""),
});

export async function exchangeGitHubCode(code: string, redirect: string): Promise<{ accessToken: string; scopes: string }> {
  const { client } = await loadGitHubClientConfig();
  if (!client) throw new Error("GitHub OAuth app is not configured yet.");
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      client_id: client.id,
      client_secret: client.secret,
      code,
      redirect_uri: redirect,
    }),
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });
  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !json || json.error) {
    throw new Error(typeof json?.error_description === "string" ? json.error_description : "GitHub refused the OAuth sign-in.");
  }
  const parsed = tokenSchema.safeParse(json);
  if (!parsed.success) throw new Error("GitHub did not return an access token.");
  return { accessToken: parsed.data.access_token, scopes: parsed.data.scope };
}

const viewerSchema = z.object({
  id: z.number().int(),
  login: z.string().min(1),
  name: z.string().nullable().optional(),
  avatar_url: z.string().optional().default(""),
});

export async function fetchGitHubViewer(token: string) {
  const response = await fetch("https://api.github.com/user", {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "user-agent": "dossier-local",
    },
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`GitHub rejected the token (HTTP ${response.status}).`);
  const parsed = viewerSchema.safeParse(await response.json());
  if (!parsed.success) throw new Error("Unexpected response from GitHub /user.");
  return {
    githubUserId: String(parsed.data.id),
    username: parsed.data.login,
    name: parsed.data.name ?? "",
    avatarUrl: parsed.data.avatar_url ?? "",
  };
}

/** Saves or updates a GitHub account (supports unlimited accounts, keyed by githubUserId). */
export async function saveGitHubAccount({
  token,
  scopes = "",
  defaultArea = WorkArea.PERSONAL,
}: {
  token: string;
  scopes?: string;
  defaultArea?: WorkArea;
}) {
  const viewer = await fetchGitHubViewer(token);
  const accessTokenEnc = encryptSecret(GITHUB_TOKEN, token);
  return prisma.gitHubAccount.upsert({
    where: { githubUserId: viewer.githubUserId },
    create: {
      githubUserId: viewer.githubUserId,
      username: viewer.username,
      name: viewer.name,
      avatarUrl: viewer.avatarUrl,
      accessTokenEnc,
      scopes,
      defaultArea,
    },
    update: {
      username: viewer.username,
      name: viewer.name,
      avatarUrl: viewer.avatarUrl,
      accessTokenEnc,
      scopes,
      syncProblem: null,
    },
  });
}

export function decryptGitHubToken(accessTokenEnc: string): string {
  return decryptSecret(GITHUB_TOKEN, accessTokenEnc);
}
