import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { CodeBlock } from "./code-block";
import { NumberedSteps } from "./numbered-steps";
import { Section } from "./section";

export const createPaymentRequest = `curl -X POST "$ANTIGONE_URL/api/v1/payments" \\
  -H "Authorization: Bearer $ANTIGONE_API_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: order-1042:1" \\
  -d '{
    "amount": 25000,
    "reference": "order-1042",
    "description": "2 x Coffee beans 250 g",
    "successUrl": "https://shop.example/orders/1042/thanks",
    "cancelUrl": "https://shop.example/cart"
  }'`;

// Without what follows the `#` the link cannot be paid.
export const createPaymentResponse = `{
  "id": "pay_6f1c…",
  "status": "created",
  "checkoutUrl": "https://…/pay/pay_6f1c…#c=…",
  "amount": 25000,
  "fee": 330
}`;

const steps = [
  {
    title: "Create the payment",
    description:
      "Your server sends the amount in sats, your order number and where the customer goes afterwards.",
  },
  {
    title: "Send the customer to checkoutUrl",
    description:
      "Redirect to the whole address, including what follows the #. The customer pays there and comes back to your shop.",
  },
  {
    title: "Receive the webhook",
    description:
      "We tell your server when the payment is paid, and again when the money is released to you, refunded or disputed.",
  },
];

/** The path of an order, with the answer to the call shown in the hero. */
export function ApiSteps() {
  return (
    <Section title="Three steps to a paid order.">
      <div className="mt-12 grid items-center gap-12 lg:grid-cols-[1.15fr_1fr]">
        <NumberedSteps steps={steps} />
        <CodeBlock label="What your server gets back" code={createPaymentResponse} />
      </div>
    </Section>
  );
}

const included = [
  {
    title: "The payment page",
    description: "The order, the QR code and a countdown, on the phone or the computer.",
  },
  {
    title: "Lightning",
    description: "Customers can choose it on the same page. You integrate nothing more.",
  },
  {
    title: "The receipt",
    description: "The customer keeps it, and uses it to report a problem or collect a refund.",
  },
  {
    title: "Refunds",
    description: "Give back all or part of a payment from the dashboard, without writing code.",
  },
];

export function ApiIncluded() {
  return (
    <Section title="What you don't have to build." className="border-y border-dashed bg-card/60">
      <ul className="mt-12 grid gap-x-12 border-t border-dashed sm:grid-cols-2">
        {included.map((item) => (
          <li key={item.title} className="border-b border-dashed py-6">
            <h3 className="text-xl font-semibold">{item.title}</h3>
            <p className="mt-1 text-pretty text-muted-foreground">{item.description}</p>
          </li>
        ))}
      </ul>
    </Section>
  );
}

const textLink = "font-medium text-primary-text underline underline-offset-4";

export function ApiShipping() {
  return (
    <Section title="Know when to ship.">
      <div className="mt-12 grid gap-12 md:grid-cols-3">
        <div>
          <h3 className="text-xl font-semibold">Signed webhooks</h3>
          <p className="mt-2 text-pretty text-muted-foreground">
            Every event is signed with a secret only you and the gateway have. If your server is
            down we try again, 6 attempts in total.
          </p>
        </div>
        <div>
          <h3 className="text-xl font-semibold">Check before you ship</h3>
          <p className="mt-2 text-pretty text-muted-foreground">
            A message is not money. Your server should check the event, then look for the payment on
            the network. The guide has{" "}
            <Link href="/docs/webhooks#do-not-trust-the-event-blindly" className={textLink}>
              the code to copy
            </Link>
            .
          </p>
        </div>
        <div>
          <h3 className="text-xl font-semibold">Safe to retry</h3>
          <p className="mt-2 text-pretty text-muted-foreground">
            Send one Idempotency-Key per checkout attempt. If that call is repeated you get the same
            payment back, never a second one. A new attempt takes a new key.
          </p>
        </div>
      </div>
    </Section>
  );
}

const guides = [
  {
    title: "Quickstart",
    description: "Create and pay a first payment with curl.",
    href: "/docs/quickstart",
  },
  {
    title: "Next.js guide",
    description: "A complete shop, from checkout to refunds.",
    href: "/docs/nextjs-guide",
  },
  {
    title: "Webhooks",
    description: "Events, signature, retries and checks.",
    href: "/docs/webhooks",
  },
  {
    title: "API reference",
    description: "Every field, status and error.",
    href: "/docs/reference",
  },
];

export function ApiGuides() {
  return (
    <Section title="Read on in the docs." className="border-t border-dashed">
      <ul className="mt-12 grid gap-4 sm:grid-cols-2">
        {guides.map((guide) => (
          <li key={guide.href}>
            <Link
              href={guide.href}
              className="group flex h-full items-center justify-between gap-4 rounded-lg border bg-card/60 p-6 transition-colors hover:bg-muted"
            >
              <span>
                <span className="block text-lg font-semibold">{guide.title}</span>
                <span className="mt-1 block text-muted-foreground">{guide.description}</span>
              </span>
              <ArrowRight
                aria-hidden
                className="size-5 shrink-0 text-primary-text transition-transform group-hover:translate-x-1 motion-reduce:transform-none"
              />
            </Link>
          </li>
        ))}
      </ul>
    </Section>
  );
}
