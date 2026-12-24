import { Screenshot } from "./screenshot";
import { Section } from "./section";

const uses = [
  {
    screen: "web-lightning",
    alt: "The payment page in a browser with Lightning selected: a QR code to pay exactly 6,166 sats, 6,100 plus a 66 sats fee.",
    where: "On the payment page",
    title: "Your customer picks Lightning and scans.",
    description:
      "They get an invoice for the exact amount plus the Lightning fee, shown before they pay. You get the same payment as any other, with the same 7 days of protection. A refund can go back to a Lightning wallet too.",
  },
  {
    screen: "app-lightning",
    alt: "The app's Receive screen with Lightning selected: an invoice QR code, you receive 25,000 sats, Lightning fee 113 sats, they pay 25,113 sats.",
    where: "In the app",
    title: "Top up your wallet from Lightning.",
    description:
      "Open Receive, choose Lightning and enter an amount. Whoever pays the invoice covers the fee, so 25,000 sats asked are 25,000 sats received. This is a direct transfer, so it has no dispute window.",
  },
] as const;

/** Lightning on the hosted pay page (`NEXT_PUBLIC_LIGHTNING_ENABLED`) and in the app's wallet. */
export function Lightning() {
  return (
    <Section
      id="lightning"
      label="Lightning"
      title="Customers can pay from the Lightning wallet they already have."
      lead="They need no Antigone app and no account. The payment page opens in their browser and gives them an invoice."
      className="border-y border-dashed bg-card/60"
    >
      <ul className="mt-12 grid gap-16 lg:grid-cols-2 lg:gap-12">
        {uses.map((use) => (
          <li key={use.screen} className="flex flex-col items-center gap-8 sm:flex-row lg:gap-6">
            <Screenshot screen={use.screen} alt={use.alt} className="w-64 lg:w-56" />
            <div>
              <p className="text-sm font-semibold text-primary-text">{use.where}</p>
              <h3 className="mt-2 text-xl font-semibold text-balance">{use.title}</h3>
              <p className="mt-2 text-pretty text-muted-foreground">{use.description}</p>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}
