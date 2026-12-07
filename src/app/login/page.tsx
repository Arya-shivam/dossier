import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { BrandMark } from "@/components/brand-mark";
import { getSession } from "@/lib/auth/session";

import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };

/** Password-only sign-in, outside the app shell (PRD AUTH-1, AUTH-8). */
export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  if (await getSession()) redirect("/");
  const { next } = await searchParams;

  return (
    <main className="almanac-login relative flex min-h-screen items-center justify-center p-6">
      <div aria-hidden="true" className="almanac-wallpaper" />
      <div className="flex w-full max-w-[440px] flex-col gap-8 rounded-panel border border-line-card bg-card p-8 sm:p-10">
        <div className="flex flex-col items-start gap-2">
          <BrandMark className="size-10" />
          <div className="flex flex-col">
            <div className="font-serif text-[30px] font-medium tracking-[-0.01em]">Almanac</div>
            <div className="text-sm text-muted">Your daily hub &amp; career workspace</div>
          </div>
        </div>
        <LoginForm next={typeof next === "string" ? next : undefined} />
        <p className="text-meta leading-[1.6] text-pretty text-muted">
          Your password is set on the server, as a hash in{" "}
          <code className="font-mono text-label">DOSSIER_PASSWORD</code>. Forgot it? Make a new hash with{" "}
          <code className="font-mono text-label">hash-password</code> and restart.
        </p>
      </div>
    </main>
  );
}
