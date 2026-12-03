import { type NextRequest, NextResponse } from "next/server";

import { getSession } from "@/lib/auth/session";
import { env } from "@/lib/env";
import { saveGoogleAccount } from "@/lib/google/account";
import { GoogleError } from "@/lib/google/errors";
import { emailFromIdToken, exchangeCode, redirectUri, verifyState } from "@/lib/google/oauth";
import { publicOrigin } from "@/lib/google/origin";
import { logServerError } from "@/lib/log";

function desktopReturnPage(outcome: string): Response {
  const ok = outcome === "connected";
  const title = ok ? "Google Connected" : "Google Sign-In Did Not Complete";
  const body = ok
    ? "Your Google account is now connected to Almanac. You can close this browser tab and return to the Almanac desktop app."
    : `Google sign-in ended with status: ${outcome}. You can close this tab and try again in Almanac Settings.`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>body{font-family:system-ui,-apple-system,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f8f7f4;color:#18181b}main{max-width:420px;padding:28px;border:1px solid #e5e7eb;border-radius:12px;background:#fff;text-align:center}h1{font-size:18px;margin:0 0 8px}p{font-size:14px;color:#52525b;line-height:1.5;margin:0}</style></head><body><main><h1>${title}</h1><p>${body}</p></main></body></html>`;
  return new Response(html, {
    status: ok ? 200 : 400,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store" },
  });
}

/**
 * Where Google sends the browser back after consent (E15-1). It comes from
 * Google's site, so route()'s same-origin check can't apply: the signed
 * state proves Dossier started it, and the session that it's the user.
 * In Desktop mode (ADR-007), Google consent happens in the OS system browser
 * (which doesn't hold WebView2's cookie), so the signed state JWT alone proves
 * this local Dossier instance initiated the flow.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const origin = publicOrigin(request);
  const session = await getSession();
  const desktopExternalBrowser = Boolean(env.DOSSIER_DESKTOP) && !session;

  const back = (outcome: string) => {
    if (desktopExternalBrowser) return desktopReturnPage(outcome);
    const url = new URL("/settings?section=google", origin);
    url.searchParams.set("google", outcome);
    const response = NextResponse.redirect(url);
    response.headers.set("cache-control", "private, no-store");
    return response;
  };

  if (!session && !desktopExternalBrowser) return NextResponse.redirect(new URL("/login", origin));
  const params = request.nextUrl.searchParams;
  if (!(await verifyState(params.get("state")))) return back("expired");
  if (params.get("error")) return back(params.get("error") === "access_denied" ? "denied" : "failed");
  const code = params.get("code");
  if (!code) return back("failed");

  try {
    const tokens = await exchangeCode(code, redirectUri(origin));
    const email = emailFromIdToken(tokens.id_token);
    if (!email) return back("failed");
    await saveGoogleAccount({ email, refreshToken: tokens.refresh_token, scopes: tokens.scope });
    return back("connected");
  } catch (error) {
    if (!(error instanceof GoogleError)) logServerError("google callback", error);
    return back(error instanceof GoogleError && error.problem === "rejected" ? "rejected" : "failed");
  }
}
