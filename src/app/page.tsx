import Link from "next/link";
import { ArrowRight, BookOpen, KeyRound, LogIn, ShieldCheck, Zap } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Logo } from "@/components/ui/logo";

const entries = [
  {
    href: "/login",
    icon: <LogIn />,
    eyebrow: "Merchants and admin",
    title: "Sign in",
    description:
      "Open your dashboard: payments, payout address, webhooks, API keys and your wallet. No email, no password: your key is your account.",
    cta: "Go to login",
  },
  {
    href: "/docs",
    icon: <BookOpen />,
    eyebrow: "Developers",
    title: "Documentation",
    description:
      "Integrate Antigone Pay into your shop: setup, the payment API, webhooks, payment statuses and a complete Next.js guide.",
    cta: "Read the docs",
  },
];

const principles = [
  {
    icon: <ShieldCheck />,
    title: "Self-custody",
    description: "Every payment sits in its own Arkade contract. The gateway never holds funds.",
  },
  {
    icon: <KeyRound />,
    title: "Verified in the browser",
    description: "Buyers and merchants check each contract themselves before anything is signed.",
  },
  {
    icon: <Zap />,
    title: "Bitcoin, instantly",
    description: "Payments settle on Arkade, Bitcoin's layer 2, in seconds and in sats.",
  },
];

export default function Home() {
  return (
    <div className="relative isolate min-h-screen overflow-x-clip">
      <div
        aria-hidden
        className="pointer-events-none absolute -top-40 left-1/2 -z-10 size-[36rem] -translate-x-1/2 rounded-full bg-primary/30 blur-3xl"
      />
      <header className="mx-auto flex max-w-5xl items-center justify-between px-4 py-6 sm:px-8">
        <Logo />
        <Button variant="ghost" action="muted" size="sm" asChild>
          <Link href="/login">
            <LogIn />
            Sign in
          </Link>
        </Button>
      </header>

      <main className="mx-auto flex max-w-5xl flex-col gap-14 px-4 pt-10 pb-20 sm:px-8 sm:pt-16">
        <section className="max-w-2xl space-y-5">
          <span className="font-mono text-xs tracking-widest text-muted-foreground uppercase">
            Non-custodial payment gateway
          </span>
          <h1 className="font-serif text-4xl leading-tight font-semibold text-balance sm:text-5xl">
            Accept Bitcoin without trusting anyone with it.
          </h1>
          <p className="text-lg text-pretty text-muted-foreground">
            Antigone Pay adds &quot;pay with Bitcoin&quot; to your shop through a simple API and a
            hosted checkout. Funds go from the buyer&apos;s wallet to a contract that only pays you,
            the buyer or a dispute verdict.
          </p>
        </section>

        <section aria-label="Get started" className="grid gap-4 sm:grid-cols-2">
          {entries.map((entry) => (
            <Link
              key={entry.href}
              href={entry.href}
              className="group flex flex-col gap-4 rounded-xl border bg-card p-6 shadow-sm transition-colors outline-none hover:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <span
                aria-hidden
                className="flex size-11 items-center justify-center rounded-md bg-primary text-primary-foreground [&_svg]:size-5"
              >
                {entry.icon}
              </span>
              <div className="space-y-2">
                <p className="font-mono text-xs tracking-widest text-muted-foreground uppercase">
                  {entry.eyebrow}
                </p>
                <h2 className="font-serif text-2xl font-semibold">{entry.title}</h2>
                <p className="text-sm text-pretty text-muted-foreground">{entry.description}</p>
              </div>
              <span className="mt-auto flex items-center gap-1 text-sm font-semibold">
                {entry.cta}
                <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
              </span>
            </Link>
          ))}
        </section>

        <section aria-label="Principles" className="grid gap-6 border-t pt-10 sm:grid-cols-3">
          {principles.map((principle) => (
            <div key={principle.title} className="flex gap-4">
              <span
                aria-hidden
                className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted text-foreground [&_svg]:size-5"
              >
                {principle.icon}
              </span>
              <div className="space-y-1">
                <p className="font-semibold">{principle.title}</p>
                <p className="text-sm text-pretty text-muted-foreground">{principle.description}</p>
              </div>
            </div>
          ))}
        </section>
      </main>

      <footer className="mx-auto max-w-5xl px-4 pb-8 font-mono text-xs text-muted-foreground sm:px-8">
        Running on mutinynet (Bitcoin signet): test sats only.
      </footer>
    </div>
  );
}
