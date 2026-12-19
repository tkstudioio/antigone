import Link from "next/link";
import { ArrowRight, BookOpen } from "lucide-react";

import { Button } from "@tkstudio/design-system";
import { Eyebrow, indexLabel, Section } from "./section";

const dashboardSteps = [
  {
    title: "Open your account",
    description:
      "No email, no password, no documents to upload. Pick a name, write the 12 recovery words on paper and you are in.",
  },
  {
    title: "New payment",
    description:
      "Amount, description and, if you like, your own reference (the order number, the table). One click and the payment link is ready.",
  },
  {
    title: "Show the QR or send the link",
    description:
      "The customer scans it or opens it on their phone. From the moment they press “Pay now” they have 10 minutes to pay.",
  },
  {
    title: "Follow the payment",
    description:
      "Every payment has its own page: status, full or partial refund, and any dispute with its chat.",
  },
];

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

const events = [
  { type: "payment.paid", meaning: "The customer paid: prepare the order" },
  { type: "payment.released", meaning: "The money is in your wallet" },
  { type: "payment.refunded", meaning: "A refund, full or partial" },
  { type: "payment.disputed", meaning: "The customer opened a dispute" },
  { type: "payment.resolved", meaning: "The dispute is closed" },
  { type: "payment.expired", meaning: "The link expired without a payment" },
];

const details = [
  {
    title: "A payment page ready to use",
    description:
      "You create the payment and redirect the customer. QR, countdown, receipt and the way back to your shop are handled for you.",
  },
  {
    title: "No double charges",
    description:
      "Every request carries its own idempotency key: if the network drops and you retry, there is still only one payment.",
  },
  {
    title: "Signed notifications, with retries",
    description:
      "Every status change reaches your server signed. If your server is down we retry up to five times over the day.",
  },
  {
    title: "Complete documentation",
    description:
      "A step-by-step Next.js guide, an OpenAPI 3.1 reference generated from the code, a test environment with bitcoin of no value.",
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

export function Integrate() {
  return (
    <Section
      id="integrate"
      number="05"
      label="For those who sell online"
      title="From the first payment in five minutes to a full integration."
      lead="Start from the dashboard, without writing a line of code. When you need it, your site creates the same payment by itself, with one call."
    >
      <div className="mt-12 grid gap-12 lg:grid-cols-[1fr_1.15fr]">
        <div>
          <Eyebrow className="text-primary-text">A · no code</Eyebrow>
          <h3 className="mt-2 text-2xl font-semibold">
            Create a payment on the fly from the dashboard.
          </h3>
          <ol className="mt-6 border-t border-dashed">
            {dashboardSteps.map((step, index) => (
              <li
                key={step.title}
                className="grid grid-cols-[2.5rem_1fr] gap-x-2 border-b border-dashed py-4"
              >
                <Eyebrow aria-hidden className="pt-1">
                  {indexLabel(index)}
                </Eyebrow>
                <div>
                  <p className="font-semibold">{step.title}</p>
                  <p className="mt-1 text-sm text-pretty text-muted-foreground">
                    {step.description}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </div>

        <div className="min-w-0">
          <Eyebrow className="text-primary-text">B · with your software</Eyebrow>
          <h3 className="mt-2 text-2xl font-semibold">
            One call to create the payment, one notification when it is paid.
          </h3>
          <div className="mt-6 space-y-4">
            <CodeBlock label="Your server creates the payment" code={request} />
            <CodeBlock label="Response: send the customer to checkoutUrl" code={response} />
          </div>
        </div>
      </div>

      <div className="mt-12 overflow-hidden rounded-xl border bg-card/60">
        <div className="border-b border-dashed px-6 py-4">
          <Eyebrow>The notifications your server receives</Eyebrow>
        </div>
        <ul className="grid sm:grid-cols-2 lg:grid-cols-3">
          {events.map((event) => (
            <li
              key={event.type}
              className="border-b border-dashed px-6 py-4 sm:odd:border-r lg:border-r lg:nth-[3n]:border-r-0 lg:nth-last-[-n+3]:border-b-0"
            >
              <p className="font-mono text-sm text-primary-text">{event.type}</p>
              <p className="mt-1 text-sm text-muted-foreground">{event.meaning}</p>
            </li>
          ))}
        </ul>
      </div>

      <ul className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
        {details.map((detail) => (
          <li key={detail.title} className="border-t-2 border-primary pt-4">
            <p className="font-semibold">{detail.title}</p>
            <p className="mt-2 text-sm leading-6 text-pretty text-muted-foreground">
              {detail.description}
            </p>
          </li>
        ))}
      </ul>

      <div className="mt-12 flex flex-wrap items-center gap-x-6 gap-y-4">
        <Button size="lg" asChild>
          <Link href="/create">Open an account</Link>
        </Button>
        <Button variant="outline" action="primary" size="lg" asChild>
          <Link href="/docs">
            <BookOpen aria-hidden />
            Read the documentation
            <ArrowRight aria-hidden />
          </Link>
        </Button>
      </div>
    </Section>
  );
}
