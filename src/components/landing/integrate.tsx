import Link from "next/link";
import { BookOpen } from "lucide-react";

import { Button } from "@tkstudio/design-system";
import { Eyebrow, Section } from "./section";

const request = `curl -X POST "$ANTIGONE_URL/api/v1/payments" \\
  -H "Authorization: Bearer $ANTIGONE_API_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: order-1042" \\
  -d '{
    "amount": 25000,
    "reference": "order-1042",
    "description": "2 x Coffee beans 250 g",
    "successUrl": "https://shop.example/orders/1042/thanks",
    "cancelUrl": "https://shop.example/cart"
  }'`;

const response = `{
  "id": "pay_6f1c…",
  "status": "created",
  "checkoutUrl": "https://…/pay/pay_6f1c…",
  "amount": 25000,
  "fee": 330
}`;

const ways = [
  {
    title: "Send a payment link",
    description:
      "Enter an amount and a description in the dashboard. You get a link and a QR code to put in a chat, an email or an invoice.",
  },
  {
    title: "Add it to your checkout",
    description:
      "Create the payment from your server and redirect the customer to checkoutUrl. We host the page, the countdown and the receipt.",
  },
  {
    title: "Know when to ship",
    description:
      "A signed webhook tells your server when a payment is paid, released, refunded or disputed. If your server is down, we retry.",
  },
];

function CodeBlock({ label, code }: { label: string; code: string }) {
  return (
    <figure className="dark overflow-hidden rounded-xl border bg-background text-foreground">
      <figcaption className="border-b border-dashed px-4 py-2">
        <Eyebrow>{label}</Eyebrow>
      </figcaption>
      <pre className="overflow-x-auto p-4 font-mono text-xs leading-6">
        <code>{code}</code>
      </pre>
    </figure>
  );
}

/** Charging online: a link from the dashboard, or the API. */
export function Integrate() {
  return (
    <Section
      id="integrate"
      label="Online payments"
      title="Start with a link. Automate it with one API call."
    >
      <div className="mt-12 grid gap-12 lg:grid-cols-[1fr_1.15fr]">
        <div>
          <ul className="border-t border-dashed">
            {ways.map((way) => (
              <li key={way.title} className="border-b border-dashed py-6">
                <h3 className="text-xl font-semibold">{way.title}</h3>
                <p className="mt-1 text-pretty text-muted-foreground">{way.description}</p>
              </li>
            ))}
          </ul>
          <Button variant="outline" action="primary" size="lg" className="mt-8" asChild>
            <Link href="/docs/quickstart">
              <BookOpen aria-hidden />
              Open the quickstart
            </Link>
          </Button>
        </div>
        <div className="min-w-0 space-y-4">
          <CodeBlock label="Your server creates the payment" code={request} />
          <CodeBlock label="Send the customer to checkoutUrl" code={response} />
        </div>
      </div>
    </Section>
  );
}
