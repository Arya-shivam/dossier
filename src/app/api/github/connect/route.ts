import { NextResponse } from "next/server";

import { WorkArea } from "@/generated/prisma/enums";
import { githubAuthorizeUrl, githubRedirectUri, loadGitHubClientConfig, signGitHubState } from "@/lib/github/oauth";
import { publicOrigin } from "@/lib/google/origin";
import { route } from "@/lib/route";

/** Starts connecting a GitHub account via OAuth; supports connecting multiple accounts. */
export const GET = route(async (request) => {
  const { client } = await loadGitHubClientConfig();
  const origin = publicOrigin(request);
  const back = new URL("/settings?section=github", origin);
  if (!client) {
    back.searchParams.set("github", "not-configured");
    return NextResponse.redirect(back);
  }
  const area = request.nextUrl.searchParams.get("area") === "OFFICE" ? WorkArea.OFFICE : WorkArea.PERSONAL;
  const state = await signGitHubState(area);
  return NextResponse.redirect(githubAuthorizeUrl({ clientId: client.id, redirect: githubRedirectUri(origin), state }));
});
