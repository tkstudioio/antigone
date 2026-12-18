import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Phone, PhoneAmount, PhoneButton, PhoneRow } from "./phone";
import { Eyebrow } from "./section";

const audiences = [
  { label: "I pay with my phone", href: "#buyers" },
  { label: "I run a café, a stall, a shop", href: "#pos" },
  { label: "I sell online or build software", href: "#integrate" },
];

export function Hero() {
  return (
    <section className="relative isolate">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(42%_52%_at_82%_34%,color-mix(in_oklch,var(--primary)_22%,transparent),transparent_70%),radial-gradient(28%_32%_at_6%_10%,color-mix(in_oklch,var(--chart-2)_18%,transparent),transparent_70%)]"
      />

      <div className="mx-auto max-w-6xl px-4 sm:px-8">
        <div className="grid items-center gap-12 py-20 md:py-28 lg:grid-cols-[1.3fr_1fr]">
          <div>
            <Eyebrow>
              01 <span aria-hidden>—</span> Antigone Pay
            </Eyebrow>
            <h1 className="mt-4 font-serif text-4xl leading-tight font-semibold text-balance sm:text-5xl">
              Pay in bitcoin like with a card.{" "}
              <span className="underline decoration-primary decoration-dashed decoration-[3px] underline-offset-[0.18em]">
                With nobody in between.
              </span>
            </h1>
            <p className="mt-6 max-w-[48ch] text-lg text-pretty text-muted-foreground">
              Scan a code, confirm with your face, done. The money goes through no bank and not
              through us, yet if what you bought is not as promised you can dispute it and get it
              back.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-4">
              <Button size="lg" asChild>
                <Link href="/create">Create an account</Link>
              </Button>
              <Button variant="ghost" action="primary" size="md" asChild>
                <a href="#safety">
                  How the money is protected <ArrowRight aria-hidden />
                </a>
              </Button>
            </div>
            <p className="mt-8 max-w-[60ch] border-l-2 border-primary pl-4 text-sm text-pretty text-muted-foreground">
              Antigone Pay is in preview: today it runs on a test network, with bitcoin of no value,
              and the iPhone app is available by invitation.
            </p>
          </div>

          <div className="flex flex-col items-center gap-2">
            <Phone>
              <Eyebrow className="text-primary">You are paying</Eyebrow>
              <p className="mt-1 text-lg font-semibold">Central Café</p>
              <p className="text-xs text-muted-foreground">
                Verified shop · 2 coffees, 1 croissant
              </p>
              <PhoneAmount sats={4200} className="my-6" />
              <div>
                <PhoneRow label="Fee" value="already included" />
                <PhoneRow label="You can dispute until" value="Dec 25" />
                <PhoneRow label="Time to pay" value="9:41" />
              </div>
              <PhoneButton>Pay with Face ID</PhoneButton>
            </Phone>
            <Eyebrow className="text-[0.65rem]">Illustrative screen</Eyebrow>
          </div>
        </div>

        <nav aria-label="Who is it for" className="border-y border-dashed bg-background/60">
          <ul className="grid sm:grid-cols-3">
            {audiences.map((audience) => (
              <li
                key={audience.href}
                className="border-b border-dashed last:border-b-0 sm:border-r sm:border-b-0 sm:last:border-r-0"
              >
                <a
                  href={audience.href}
                  className="group flex items-center justify-between gap-2 px-4 py-4 text-sm font-semibold transition-colors hover:bg-muted"
                >
                  {audience.label}
                  <ArrowRight
                    aria-hidden
                    className="size-4 text-primary transition-transform group-hover:translate-x-0.5"
                  />
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </section>
  );
}
