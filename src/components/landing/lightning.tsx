import { Screenshot } from "./screenshot";
import { Section } from "./section";

const facts = [
  {
    title: "Your customer picks Lightning and scans.",
    description:
      "They get an invoice for the exact amount plus the Lightning fee, shown before they pay.",
  },
  {
    title: "You get the same payment as any other.",
    description:
      "It arrives in the same list and has the same 7 days of protection. A refund can go back to a Lightning wallet too.",
  },
];

/** Lightning on the hosted pay page (`NEXT_PUBLIC_LIGHTNING_ENABLED`), whatever product made the payment. */
export function Lightning() {
  return (
    <Section
      id="lightning"
      label="Lightning"
      title="Customers can pay from the Lightning wallet they already have."
      lead="They need no Antigone app and no account. The payment page opens in their browser and gives them an invoice."
      className="border-y border-dashed bg-card/60"
    >
      <div className="mt-12 grid items-center gap-12 lg:grid-cols-[1fr_auto] lg:gap-24">
        <ul className="border-t border-dashed">
          {facts.map((fact) => (
            <li key={fact.title} className="border-b border-dashed py-6">
              <h3 className="text-xl font-semibold text-balance">{fact.title}</h3>
              <p className="mt-1 text-pretty text-muted-foreground">{fact.description}</p>
            </li>
          ))}
        </ul>
        <Screenshot
          screen="web-lightning"
          alt="The payment page in a browser with Lightning selected: a QR code to pay exactly 6,166 sats, 6,100 plus a 66 sats fee."
          className="mx-auto w-64 sm:w-72"
        />
      </div>
    </Section>
  );
}
