import Link from "next/link";
import { BookOpen } from "lucide-react";

import { Button, H1, Lead } from "@tkstudio/design-system";
import { Screenshot } from "./screenshot";
import { Eyebrow } from "./section";

export function Hero() {
  return (
    <section className="relative isolate">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(42%_52%_at_82%_34%,color-mix(in_oklch,var(--chart-1)_22%,transparent),transparent_70%),radial-gradient(28%_32%_at_6%_10%,var(--glow-accent),transparent_70%)]"
      />

      <div className="mx-auto grid max-w-6xl items-center gap-12 px-4 py-16 sm:px-8 md:py-24 lg:grid-cols-[1.1fr_1fr]">
        <div>
          <Eyebrow>Bitcoin payments for shops and websites</Eyebrow>
          <H1 className="mt-4 text-balance sm:text-5xl">
            Get paid in bitcoin, straight to your own wallet.
          </H1>
          <Lead className="mt-6 max-w-[48ch] text-pretty text-muted-foreground">
            Charge from your phone or from your website. Customers pay with the Antigone app or a
            Lightning wallet, and have 7 days to report a problem before the money is yours.
          </Lead>
          <div className="mt-8 flex items-center gap-3 sm:gap-4">
            <Button
              size="lg"
              className="max-sm:order-last max-sm:flex-auto max-sm:px-3 max-sm:text-sm"
              asChild
            >
              <Link href="/create">
                <span>
                  Create <span className="max-sm:hidden">a merchant </span>account
                </span>
              </Link>
            </Button>
            <Button
              variant="outline"
              action="primary"
              size="lg"
              className="max-sm:flex-auto max-sm:px-3 max-sm:text-sm"
              asChild
            >
              <Link href="/docs">
                <BookOpen aria-hidden />
                Read the docs
              </Link>
            </Button>
          </div>
          <p className="mt-8 max-w-[56ch] border-l-2 border-primary pl-4 text-sm text-pretty text-muted-foreground">
            Antigone Pay is in preview. It runs on a test network with bitcoin of no value, and the
            iPhone app is in closed alpha.
          </p>
        </div>

        <div className="flex items-start justify-center">
          <Screenshot
            screen="app-pos-qr"
            preload
            alt="The merchant's phone: a charge of 6,100 sats with its QR code, waiting for the customer."
            className="w-40 sm:w-60"
          />
          <Screenshot
            screen="app-pay"
            preload
            alt="The customer's phone: 2 coffees and a brioche from Shop SRL, marked as a protected payment, with the button Pay 6,100 sats."
            className="mt-16 -ml-6 w-40 sm:-ml-10 sm:w-60"
          />
        </div>
      </div>
    </section>
  );
}
