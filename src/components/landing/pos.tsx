import { Screenshot } from "./screenshot";
import { Eyebrow, Section } from "./section";

const steps = [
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

/** Charging in person with the app. */
export function Pos() {
  return (
    <Section
      id="pos"
      label="Point of sale"
      title="Your phone is the till."
      lead="A café, a market stall or a food truck can take a payment with the iPhone app and nothing else on the counter."
    >
      <div className="mt-12 grid items-center gap-12 lg:grid-cols-[1fr_auto] lg:gap-24">
        <ol className="border-t border-dashed">
          {steps.map((step, index) => (
            <li
              key={step.title}
              className="grid grid-cols-[2.5rem_1fr] gap-x-2 border-b border-dashed py-6"
            >
              <Eyebrow aria-hidden className="pt-1.5 text-primary-text">
                {index + 1}
              </Eyebrow>
              <div>
                <h3 className="text-xl font-semibold">{step.title}</h3>
                <p className="mt-1 text-pretty text-muted-foreground">{step.description}</p>
              </div>
            </li>
          ))}
        </ol>
        <Screenshot
          screen="app-pos-items"
          alt="The POS tab: 2 coffees and a brioche add up to 6,100 sats, with the button Charge 6,100 sats."
          className="mx-auto w-64 sm:w-72"
        />
      </div>
    </Section>
  );
}
