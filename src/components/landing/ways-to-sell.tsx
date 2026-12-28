import type { ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { H2, Lead } from "@tkstudio/design-system";
import { windows } from "./screenshot";

const call = `POST /api/v1/payments

{
  "amount": 25000,
  "reference": "order-1042",
  "description": "2 x Coffee beans"
}`;

type Way = {
  /** Also an anchor: `pos` and `integrate` were sections of this page. */
  id: string;
  title: string;
  description: string;
  product: string;
  href: string;
  /** Decoration: the title and the description say the same. */
  picture: ReactNode;
};

const ways: Way[] = [
  {
    id: "pos",
    title: "At the counter",
    description:
      "Add up the order on your phone and show a code. The iPhone app is in closed alpha; the dashboard does it today.",
    product: "Mobile app",
    href: "/products/app",
    picture: (
      <Image
        src="/landing/app-pos-qr.webp"
        alt=""
        width={780}
        height={1695}
        sizes="240px"
        className="mx-auto w-3/5 rounded-t-3xl border-4 border-b-0 border-foreground/80"
      />
    ),
  },
  {
    id: "link",
    title: "With a link",
    description:
      "Type a price and send the link in a chat, an email or an invoice. Follow the payment and refund it from your browser.",
    product: "Dashboard",
    href: "/products/dashboard",
    picture: (
      <Image
        src="/landing/dashboard-link.png"
        alt=""
        {...windows["dashboard-link"]}
        sizes="340px"
        className="mx-auto w-4/5 rounded-t-lg border border-b-0"
      />
    ),
  },
  {
    id: "integrate",
    title: "On your website",
    description:
      "One call from your server creates the payment. We host the payment page and tell you when the money has arrived.",
    product: "API",
    href: "/products/api",
    picture: (
      <pre className="dark mx-auto h-full w-11/12 overflow-hidden rounded-t-lg border border-b-0 bg-background p-4 font-mono text-xs leading-6 text-foreground">
        <code>{call}</code>
      </pre>
    ),
  },
];

/** Where the homepage sends people on: each way of selling has its product, and its page. */
export function WaysToSell() {
  return (
    <section aria-labelledby="ways-to-sell" className="border-t border-dashed py-20 md:py-28">
      <div className="mx-auto max-w-6xl px-4 sm:px-8">
        <header className="max-w-3xl space-y-4">
          <H2 id="ways-to-sell" className="text-balance sm:text-4xl">
            How do you sell?
          </H2>
          <Lead className="text-pretty text-muted-foreground">
            One account covers all three. Start from the one that looks like your day.
          </Lead>
        </header>
        <ul className="mt-12 grid gap-6 lg:grid-cols-3">
          {ways.map((way) => (
            <li key={way.id} id={way.id} className="scroll-mt-24">
              <Link
                href={way.href}
                className="group flex h-full flex-col overflow-hidden rounded-xl border bg-card/60 transition-colors hover:border-primary"
              >
                <div
                  aria-hidden
                  className="h-64 overflow-hidden border-b border-dashed bg-muted/40 pt-8"
                >
                  {way.picture}
                </div>
                <div className="flex flex-1 flex-col p-6">
                  <h3 className="text-xl font-semibold">{way.title}</h3>
                  <p className="mt-2 mb-6 text-pretty text-muted-foreground">{way.description}</p>
                  <span className="mt-auto inline-flex items-center gap-2 font-semibold text-primary-text">
                    {way.product}
                    <ArrowRight
                      aria-hidden
                      className="size-4 transition-transform group-hover:translate-x-1 motion-reduce:transform-none"
                    />
                  </span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
