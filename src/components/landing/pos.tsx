import { FakeQr, Phone, PhoneAmount, PhoneButton } from "./phone";
import { Eyebrow, indexLabel, Section } from "./section";

const steps = [
  {
    title: "Type the amount",
    description:
      "A big keypad, like a card terminal. Add a note if you like: “table 4”, “two kilos of oranges”.",
  },
  {
    title: "Show the code",
    description:
      "Your phone becomes the customer's screen. Or write the payment on an NFC sticker and leave it on the counter: the customer just taps it with their phone.",
  },
  {
    title: "The customer pays from their phone",
    description:
      "With the Antigone app, or from the payment page that opens when they scan the code with the camera.",
  },
  {
    title: "You see “Paid”",
    description:
      "The screen turns green and the phone vibrates. The payment lands in today's list and you can serve the next customer.",
  },
];

const facts = [
  {
    title: "No terminal to rent",
    description:
      "All you need is the phone already in your pocket. It works at the café, at the market, on the road.",
  },
  {
    title: "The takings are yours, not ours",
    description:
      "The money reaches the wallet you choose. There is no account of ours where it waits, so nothing we could hold back.",
  },
  {
    title: "When it arrives",
    description:
      "As soon as the customer confirms the purchase, or automatically after 7 days if nobody disputes. Meanwhile it is already locked for you: the customer cannot take it back alone.",
  },
  {
    title: "Refunds without paperwork",
    description:
      "Wrong amount, or the customer changed their mind? From the dashboard you refund it all, or part of it if you both agree.",
  },
];

const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "←"];

export function Pos() {
  return (
    <Section
      id="pos"
      number="04"
      label="A point of sale in your pocket"
      title="Run a café, a market stall, a food truck? Your phone is the card terminal."
      lead="The same app you pay with also takes payments. Open the POS tab, type the figure and let the customer scan the code."
    >
      <div className="mt-12 grid items-center gap-12 lg:grid-cols-[auto_1fr]">
        <div className="flex flex-col items-center gap-2">
          <div className="flex justify-center gap-4">
            <Phone className="hidden sm:block">
              <Eyebrow className="text-primary-text">POS</Eyebrow>
              <PhoneAmount sats={4200} className="my-5" />
              <div className="mb-4 grid grid-cols-3 gap-1.5">
                {keys.map((key, index) => (
                  <span
                    key={index}
                    className="flex h-10 items-center justify-center rounded-sm border border-dashed font-mono text-sm"
                  >
                    {key}
                  </span>
                ))}
              </div>
              <PhoneButton>Charge 4,200 sats</PhoneButton>
            </Phone>
            <Phone>
              <Eyebrow className="text-primary-text">Let them scan</Eyebrow>
              <FakeQr className="mt-4 w-full" />
              <PhoneAmount sats={4200} className="mt-4 text-xl" />
              <p className="text-center text-xs text-muted-foreground">The customer is paying…</p>
              <div className="mt-auto rounded-sm border border-dashed py-2.5 text-center text-sm font-semibold">
                Write to NFC sticker
              </div>
            </Phone>
          </div>
          <Eyebrow className="text-[0.65rem]">Illustrative screens</Eyebrow>
        </div>

        <ol className="border-t border-dashed">
          {steps.map((step, index) => (
            <li
              key={step.title}
              className="grid grid-cols-[2.5rem_1fr] gap-x-2 border-b border-dashed py-5"
            >
              <Eyebrow aria-hidden className="pt-1.5 text-primary-text">
                {indexLabel(index)}
              </Eyebrow>
              <div>
                <h3 className="text-xl font-semibold">{step.title}</h3>
                <p className="mt-1 text-pretty text-muted-foreground">{step.description}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>

      <ul className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
        {facts.map((fact) => (
          <li key={fact.title} className="border-t-2 border-primary pt-4">
            <p className="font-semibold">{fact.title}</p>
            <p className="mt-2 text-sm text-pretty text-muted-foreground">{fact.description}</p>
          </li>
        ))}
      </ul>
    </Section>
  );
}
