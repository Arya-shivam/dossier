import { type NextRequest, NextResponse } from "next/server";

import { getSession } from "@/lib/auth/session";
import { exchangeGitHubCode, githubRedirectUri, saveGitHubAccount, verifyGitHubState } from "@/lib/github/oauth";
import { publicOrigin } from "@/lib/google/origin";
import { logServerError } from "@/lib/log";

/** GitHub OAuth callback: verifies signed state + session, saves encrypted token for the account. */
export async function GET(request: NextRequest): Promise<Response> {
  const origin = publicOrigin(request);
  const back = (outcome: string) => {
    const url = new URL("/settings?section=github", origin);
    url.searchParams.set("github", outcome);
    const response = NextResponse.redirect(url);
    response.headers.set("cache-control", "private, no-store");
    return response;
  };

  if (!(await getSession())) return NextResponse.redirect(new URL("/login", origin));
  const params = request.nextUrl.searchParams;
  const verified = await verifyGitHubState(params.get("state"));
  if (!verified) return back("expired");
  if (params.get("error")) return back(params.get("error") === "access_denied" ? "denied" : "failed");
  const code = params.get("code");
  if (!code) return back("failed");

  try {
    const { accessToken, scopes } = await exchangeGitHubCode(code, githubRedirectUri(origin));
    await saveGitHubAccount({ token: accessToken, scopes, defaultArea: verified.area });
    return back("connected");
  } catch (error) {
    logServerError("github callback", error);
    return back("failed");
  }
}
