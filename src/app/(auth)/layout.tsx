import { Suspense } from "react";
import Link from "next/link";
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { ArrowLeft, Fingerprint, KeyRound, ShieldCheck } from "lucide-react";

import { authOptions } from "@/lib/auth-options";

import { Button, Typography } from "@tkstudio/design-system";
import { Logo } from "@/components/logo";

const benefits = [
  { icon: <Fingerprint />, label: "No email, no password" },
  { icon: <KeyRound />, label: "Your keys stay with you" },
  { icon: <ShieldCheck />, label: "Nobody can freeze your funds" },
];

/** Redirects signed-in users away from the auth pages. Reads cookies, so it renders inside Suspense. */
async function RedirectIfSignedIn() {
  await connection();
  const session = await getServerSession(authOptions);
  if (session) redirect(session.user.isAdmin ? "/admin/disputes" : "/dashboard");
  return null;
}

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Suspense>
        <RedirectIfSignedIn />
      </Suspense>
      <main className="relative isolate grid min-h-screen w-full overflow-x-clip lg:grid-cols-2">
        {/* Brand panel (desktop only) */}
        <aside className="relative isolate hidden flex-col justify-between overflow-hidden border-r border-border bg-card p-12 lg:flex">
          <div
            aria-hidden
            className="pointer-events-none absolute -top-32 -left-32 -z-10 size-[32rem] rounded-full bg-glow-primary blur-3xl"
          />
          <Link
            href="/"
            className="w-fit rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <Logo variant="lockup" className="h-20" />
          </Link>
          <div className="flex max-w-md flex-col gap-10">
            <Typography as="p" variant="h2" className="text-balance">
              Get paid in Bitcoin. Keep control.
            </Typography>
            <ul className="flex flex-col gap-4">
              {benefits.map((benefit) => (
                <li key={benefit.label} className="flex items-center gap-4">
                  <span
                    aria-hidden
                    className="flex size-10 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary-text [&_svg]:size-5"
                  >
                    {benefit.icon}
                  </span>
                  <p className="font-semibold text-heading">{benefit.label}</p>
                </li>
              ))}
            </ul>
          </div>
          <span aria-hidden />
        </aside>

        {/* Form column */}
        <div className="flex flex-col px-4 py-6 sm:px-8">
          <div className="flex items-center justify-between lg:justify-end">
            <Link
              href="/"
              className="rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50 lg:hidden"
            >
              <Logo />
            </Link>
            <Button variant="ghost" action="muted" size="sm" asChild>
              <Link href="/" aria-label="Back to home">
                <ArrowLeft />
                <span className="hidden sm:inline">Back to home</span>
                <span className="sm:hidden">Home</span>
              </Link>
            </Button>
          </div>
          <div className="flex flex-1 items-center justify-center py-12">
            <div className="w-full max-w-md">{children}</div>
          </div>
        </div>
      </main>
    </>
  );
}
