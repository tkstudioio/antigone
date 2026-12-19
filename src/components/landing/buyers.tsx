import { Eyebrow, indexLabel, Section } from "./section";

const features = [
  {
    title: "Scan and you have paid",
    description:
      "The code at the till, an NFC sticker on the counter to tap with your phone, a link received in a chat. Confirm with Face ID and in a few seconds the shopkeeper sees “Paid”.",
  },
  {
    title: "You know everything before confirming",
    description:
      "Who you are paying, how much, that the fee is already in the price and until which day you can dispute. No surprises afterwards.",
  },
  {
    title: "Your phone checks for you",
    description:
      "Before it shows you the pay button, the app checks by itself that the money will really go to that shop, on those terms. If something is off, it tells you “Do not pay”.",
  },
  {
    title: "A receipt that does something",
    description:
      "Every purchase stays in the list. From the receipt you confirm that all went well, open a dispute or accept a refund: no forms, no phone calls.",
  },
  {
    title: "A real wallet, not an account",
    description:
      "Receive, send, move. You can keep up to ten separate wallets, for example everyday spending and savings. Refunds go straight back there.",
  },
  {
    title: "No sign-up, no password",
    description:
      "We ask for no email and no documents. Your access is 12 words you write on paper and keep: they stay on your phone, and we cannot touch your balance.",
  },
];

export function Buyers() {
  return (
    <Section
      id="buyers"
      number="02"
      label="For those who pay"
      title="As fast as tapping a card. Yours like cash."
      lead="Antigone is the app to pay in bitcoin in shops and online. It does one thing and does it well: it lets you pay quickly, and leaves you a way out if the purchase goes wrong."
    >
      <ul className="mt-12 grid overflow-hidden rounded-xl border bg-card/60 sm:grid-cols-2 lg:grid-cols-3">
        {features.map((feature, index) => (
          <li
            key={feature.title}
            className="border-b border-dashed p-6 last:border-b-0 sm:odd:border-r sm:nth-last-[-n+2]:border-b-0 lg:border-r lg:nth-[3n]:border-r-0 lg:nth-last-[-n+3]:border-b-0"
          >
            <Eyebrow className="text-primary-text">{indexLabel(index)}</Eyebrow>
            <h3 className="mt-2 text-xl font-semibold">{feature.title}</h3>
            <p className="mt-2 text-pretty text-muted-foreground">{feature.description}</p>
          </li>
        ))}
      </ul>

      <p className="mt-8 max-w-3xl text-sm leading-6 text-muted-foreground">
        Amounts are in sats, the unit bitcoin is counted in: 4,200 sats are 0.000042 bitcoin. The
        app has no euros and no conversions: you pay exactly the figure you see.
      </p>
    </Section>
  );
}
