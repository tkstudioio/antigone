import { NumberedSteps } from "./numbered-steps";
import { Screenshot } from "./screenshot";
import { Section } from "./section";

const chargeSteps = [
  {
    title: "Add up the order",
    description:
      "List what you sell and the app does the sum. It remembers your products and prices. In a hurry, type the total.",
  },
  {
    title: "Show the code",
    description:
      "The customer scans it from your screen. You can also write the payment to an NFC tag, or send it as a link.",
  },
  {
    title: "Wait for “Paid”",
    description: "Your phone buzzes when the payment arrives, and the charge joins today's list.",
  },
];

export function AppCharge() {
  return (
    <Section
      title="Take a payment in three steps."
      lead="A café, a market stall or a food truck needs nothing else on the counter."
    >
      <div className="mt-12 grid items-center gap-12 lg:grid-cols-[1fr_auto] lg:gap-24">
        <NumberedSteps steps={chargeSteps} />
        <Screenshot
          screen="app-pos-items"
          alt="The POS tab: 2 coffees and a brioche add up to 6,100 sats, with the button Charge 6,100 sats."
          className="mx-auto w-64 sm:w-72"
        />
      </div>
    </Section>
  );
}

const customerSteps = [
  {
    title: "They scan and pay",
    description:
      "They see your name and what they are buying. The phone checks the payment's terms by itself before any money moves.",
  },
  {
    title: "They keep the receipt",
    description: "It stays in the app, and refunds come back to the customer through it.",
  },
  {
    title: "They close the order, or report a problem",
    description:
      "When all is well they can confirm the order, and you are paid at once. Otherwise they have 7 days to report a problem.",
  },
];

/** The other side of the counter: the paying customer. */
export function AppCustomers() {
  return (
    <Section
      title="Your customers can pay with the same app."
      lead="Those who don't have it pay from their browser, with an Arkade or a Lightning wallet."
      className="border-y border-dashed bg-card/60"
    >
      <div className="mt-12 grid items-center gap-12 lg:grid-cols-[auto_1fr] lg:gap-20">
        <div className="flex items-start justify-center max-lg:order-last">
          <Screenshot
            screen="app-pay"
            alt="The customer's phone: 2 coffees and a brioche from Shop SRL, marked as a protected payment, with the button Pay 6,100 sats."
            className="w-40 sm:w-60"
          />
          <Screenshot
            screen="app-receipt"
            alt="A receipt in the app: 1,500 sats paid to Shop SRL, protected until 27 December, with a refund offer of 1,170 sats."
            className="mt-16 -ml-6 w-40 sm:-ml-10 sm:w-60"
          />
        </div>
        <NumberedSteps steps={customerSteps} />
      </div>
    </Section>
  );
}

const walletUses = [
  {
    title: "Receive and send",
    description:
      "What you earn is ready to spend from the same phone. The key stays on it: we never have it.",
  },
  {
    title: "Top up from Lightning",
    description:
      "Open Receive, choose Lightning and enter an amount. Whoever pays the invoice covers the fee, so 25,000 sats asked are 25,000 sats received. This is a direct transfer, so it has no dispute window.",
  },
];

export function AppWallet() {
  return (
    <Section title="A wallet in the same place.">
      <div className="mt-12 grid items-center gap-12 lg:grid-cols-[1fr_auto] lg:gap-24">
        <ul className="border-t border-dashed">
          {walletUses.map((use) => (
            <li key={use.title} className="border-b border-dashed py-6">
              <h3 className="text-xl font-semibold">{use.title}</h3>
              <p className="mt-1 text-pretty text-muted-foreground">{use.description}</p>
            </li>
          ))}
        </ul>
        <Screenshot
          screen="app-lightning"
          alt="The app's Receive screen with Lightning selected: an invoice QR code, you receive 25,000 sats, Lightning fee 113 sats, they pay 25,113 sats."
          className="mx-auto w-64 sm:w-72"
        />
      </div>
    </Section>
  );
}
