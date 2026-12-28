import Link from "next/link";

import { Section } from "./section";
import { WindowScreenshot } from "./screenshot";

const linkUses = [
  {
    title: "Set the price",
    description: "Type a total, or list what you sell and let the dashboard do the sum.",
  },
  {
    title: "Share it",
    description:
      "You get a link and a QR code to put in a chat, an email or an invoice, or to show on your screen.",
  },
  {
    title: "Watch it arrive",
    description: "The window says “Paid” when your browser has found the money on the network.",
  },
];

export function DashboardLinks() {
  return (
    <Section title="Create a payment link.">
      <div className="mt-12 grid items-center gap-12 lg:grid-cols-2 lg:gap-20">
        <ul className="border-t border-dashed">
          {linkUses.map((use) => (
            <li key={use.title} className="border-b border-dashed py-6">
              <h3 className="text-xl font-semibold">{use.title}</h3>
              <p className="mt-1 text-pretty text-muted-foreground">{use.description}</p>
            </li>
          ))}
        </ul>
        <WindowScreenshot
          screen="dashboard-link"
          alt="The New payment window: 6,100 sats and a QR code, waiting for the customer."
          className="mx-auto max-w-md"
        />
      </div>
    </Section>
  );
}

const states = [
  {
    title: "Waiting",
    description: "The customer has the link. You can cancel it until the customer starts paying.",
  },
  {
    title: "Paid, on hold",
    description:
      "The money has arrived and is locked for you. The customer has 7 days to report a problem.",
  },
  {
    title: "Paid out",
    description: "It is in your wallet, minus the fee. You did not have to ask for it.",
  },
];

export function DashboardStates() {
  return (
    <Section
      title="Know where each payment stands."
      lead="A count at the top tells you when something needs you, and one click shows it."
      className="border-y border-dashed bg-card/60"
    >
      <ul className="mt-12 grid gap-10 md:grid-cols-3">
        {states.map((state) => (
          <li key={state.title}>
            <h3 className="text-xl font-semibold">{state.title}</h3>
            <p className="mt-2 text-pretty text-muted-foreground">{state.description}</p>
          </li>
        ))}
      </ul>
    </Section>
  );
}

const refunds = [
  {
    title: "Everything",
    description: "The whole payment goes back to the customer, with no fee. You decide alone.",
  },
  {
    title: "A part of it",
    description:
      "Choose an amount, or the items to give back. The customer accepts it from the receipt, and you keep the rest minus the fee.",
  },
];

const textLink = "font-medium text-primary-text underline underline-offset-4";

export function DashboardRefunds() {
  return (
    <Section title="Refund in a few clicks.">
      <div className="mt-12 grid items-center gap-12 lg:grid-cols-2 lg:gap-20">
        <WindowScreenshot
          screen="dashboard-refund"
          alt="The refund window with “Part of it” chosen: how much goes back to the customer and how much the shop keeps."
          className="mx-auto max-w-md max-lg:order-last"
        />
        <ul className="border-t border-dashed">
          {refunds.map((refund) => (
            <li key={refund.title} className="border-b border-dashed py-6">
              <h3 className="text-xl font-semibold">{refund.title}</h3>
              <p className="mt-1 text-pretty text-muted-foreground">{refund.description}</p>
            </li>
          ))}
        </ul>
      </div>
    </Section>
  );
}

export function DashboardMore() {
  return (
    <Section title="And when it gets complicated." className="border-t border-dashed">
      <div className="mt-12 grid gap-12 md:grid-cols-2">
        <div>
          <h3 className="text-xl font-semibold">A customer reports a problem</h3>
          <p className="mt-2 text-pretty text-muted-foreground">
            You talk in a private chat on the payment&apos;s page. You can refund at any time, and
            if you can&apos;t agree Antigone decides the split. See{" "}
            <Link href="/#protection" className={textLink}>
              how buyer protection works
            </Link>
            .
          </p>
        </div>
        <div>
          <h3 className="text-xl font-semibold">You want your money elsewhere</h3>
          <p className="mt-2 text-pretty text-muted-foreground">
            Payments land in a wallet inside the dashboard, and only you hold its key. Withdraw to
            another Arkade wallet or to a Bitcoin address when you like.
          </p>
        </div>
      </div>
    </Section>
  );
}
