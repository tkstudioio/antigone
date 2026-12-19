import { Suspense } from "react";
import Link from "next/link";
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { ArrowLeft, Fingerprint, KeyRound, ShieldCheck } from "lucide-react";

import { authOptions } from "@/lib/auth-options";

import { Button, Code, Eyebrow, Muted, Typography } from "@tkstudio/design-system";
import { Logo } from "@/components/logo";

const principles = [
  {
    icon: <Fingerprint />,
    title: "No email, no password",
    description: "Your identity is a key pair. The server only ever learns your public key.",
  },
  {
    icon: <KeyRound />,
    title: "Derived in this browser",
    description: "Seed phrase + passphrase derive your key locally. Neither leaves this device.",
  },
  {
    icon: <ShieldCheck />,
    title: "Nothing to recover, nothing to leak",
    description: "There is no reset link. Keep both the seed phrase and the passphrase safe.",
  },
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
            className="pointer-events-none absolute -top-32 -left-32 -z-10 size-[32rem] rounded-full bg-primary/20 blur-3xl"
          />
          <Link
            href="/"
            className="w-fit rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <Logo />
          </Link>
          <div className="flex max-w-md flex-col gap-10">
            <div className="flex flex-col gap-4">
              <Eyebrow>Passwordless by design</Eyebrow>
              <Typography as="p" variant="h2" className="text-balance">
                Your key is your account.
              </Typography>
            </div>
            <ul className="flex flex-col gap-6">
              {principles.map((principle) => (
                <li key={principle.title} className="flex gap-4">
                  <span
                    aria-hidden
                    className="flex size-10 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary-text [&_svg]:size-5"
                  >
                    {principle.icon}
                  </span>
                  <div className="flex flex-col gap-1">
                    <p className="font-semibold text-heading">{principle.title}</p>
                    <Muted className="text-pretty">{principle.description}</Muted>
                  </div>
                </li>
              ))}
            </ul>
          </div>
          <Code className="w-fit bg-transparent p-0 text-xs text-muted-foreground">
            Schnorr · secp256k1 · BIP39
          </Code>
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
