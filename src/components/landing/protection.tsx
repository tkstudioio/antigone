import { H2, Lead } from "@tkstudio/design-system";

import { Screenshot } from "./screenshot";
import { Eyebrow } from "./section";

// The four ways a payment can end
const outcomes = [
  {
    when: "The customer confirms the order",
    then: "You are paid within seconds.",
  },
  {
    when: "Nobody does anything",
    then: "You are paid after 7 days.",
  },
  {
    when: "You refund",
    then: "All of it goes back with no fee. For a part, the customer accepts your offer first.",
  },
  {
    when: "The customer reports a problem",
    then: "You talk in a private chat. If you can't agree, Antigone decides the split. With no decision by day 10, the money returns to the customer minus the fee.",
  },
];

/**
 * How the money moves. The band always uses the dark palette (the `dark` class scopes the theme's
 * dark variables to it), in both themes.
 */
export function Protection() {
  return (
    <section
      id="protection"
      className="dark relative isolate scroll-mt-16 overflow-hidden bg-background py-20 text-foreground md:py-28"
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(50%_70%_at_12%_0%,color-mix(in_oklch,var(--primary)_40%,transparent),transparent_70%),radial-gradient(45%_60%_at_95%_100%,color-mix(in_oklch,var(--chart-3)_25%,transparent),transparent_70%)]"
      />

      <div className="mx-auto grid max-w-6xl items-center gap-12 px-4 sm:px-8 lg:grid-cols-[1fr_auto] lg:gap-24">
        <div>
          <header className="space-y-4">
            <Eyebrow>Buyer protection</Eyebrow>
            <H2 className="text-balance sm:text-4xl">
              A stranger can buy from you without having to trust you.
            </H2>
            <Lead className="text-pretty text-muted-foreground">
              Each payment is locked in its own Bitcoin contract, which can only pay you, refund the
              customer or follow a dispute. The terms are fixed before the customer pays, and their
              device checks them first.
            </Lead>
          </header>
          <dl className="mt-10 border-t border-dashed">
            {outcomes.map((outcome) => (
              <div
                key={outcome.when}
                className="grid gap-x-8 gap-y-1 border-b border-dashed py-5 sm:grid-cols-[14rem_1fr]"
              >
                <dt className="font-semibold">{outcome.when}</dt>
                <dd className="text-pretty text-muted-foreground">{outcome.then}</dd>
              </div>
            ))}
          </dl>
        </div>
        <Screenshot
          screen="app-receipt"
          alt="A receipt in the app: 1,500 sats paid to Shop SRL, protected until 27 December, with a refund offer of 1,170 sats."
          className="mx-auto w-64 sm:w-72"
        />
      </div>
    </section>
  );
}
