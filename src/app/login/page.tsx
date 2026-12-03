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
    // The form on white, the pastel wash on the right.
    <main className="grid min-h-screen bg-surface min-[960px]:grid-cols-2">
      <div className="flex items-center justify-center px-8 py-12">
      <div className="flex w-full max-w-[400px] flex-col gap-8">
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
      </div>
      {/* anytype.design.md's pastel wash: the one gradient in the app, on the one screen nobody works in. */}
      <div
        aria-hidden="true"
        className="hidden bg-[linear-gradient(135deg,#ffedbe_0%,#cdffea_35%,#b9eeff_68%,#e7d4ff_100%)] min-[960px]:grid min-[960px]:place-items-center dark:opacity-25"
      >
        <BrandMark className="size-40" />
      </div>
    </main>
  );
}
