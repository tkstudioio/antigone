import { H2, Lead } from "@tkstudio/design-system";
import { Check, X } from "lucide-react";

import { Eyebrow, indexLabel } from "./section";

// The four ways a payment can end, told as everyday situations
const outcomes = [
  {
    title: "Everything went fine",
    example: "You order a jacket. It arrives, it is the right one.",
    result:
      "You confirm from your phone and the shopkeeper is paid that very instant. Nobody has to wait for anyone.",
  },
  {
    title: "You do nothing",
    example: "You had a coffee at the café and already forgot about it.",
    result:
      "After 7 days without a dispute, the shopkeeper is paid automatically. Nobody has to approve anything.",
  },
  {
    title: "You come to an agreement",
    example: "The jacket has a broken button: you agree on a discount.",
    result:
      "The shopkeeper proposes how much to give back, you accept, each gets their share. Or they refund you in full, with no fees.",
  },
  {
    title: "You do not agree",
    example: "The jacket never arrives and the shopkeeper does not answer.",
    result:
      "Open a dispute within 7 days. The money stays put, the shopkeeper cannot collect it, and an arbiter decides how to split it.",
  },
];

const roles = [
  {
    who: "You, the customer",
    can: [
      "Confirm and let the shop be paid at once",
      "Dispute within 7 days of paying",
      "Accept or refuse a partial refund",
    ],
    cannot: ["Take the money back on your own after paying"],
  },
  {
    who: "The shopkeeper",
    can: [
      "Refund you in full, at any time",
      "Offer you a partial refund",
      "Collect on their own, but only after the 7 days",
    ],
    cannot: ["Collect while a dispute is open"],
  },
  {
    who: "Antigone Pay",
    can: ["Decide a dispute, splitting the sum between you and the shopkeeper"],
    cannot: [
      "Touch the money or send it to anyone else",
      "Decide late: after 3 days without a verdict, the sum goes back to the customer",
    ],
  },
];

/**
 * How the money moves, with no technical word in it. The band always uses the dark palette
 * (the `dark` class scopes the theme's dark variables to it), in both themes.
 */
export function Safety() {
  return (
    <section
      id="safety"
      className="dark relative isolate scroll-mt-16 overflow-hidden bg-background py-20 text-foreground md:py-28"
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(50%_70%_at_12%_0%,color-mix(in_oklch,var(--primary)_40%,transparent),transparent_70%),radial-gradient(45%_60%_at_95%_100%,color-mix(in_oklch,var(--chart-3)_25%,transparent),transparent_70%)]"
      />

      <div className="mx-auto max-w-6xl px-4 sm:px-8">
        <header className="max-w-3xl space-y-4">
          <Eyebrow>
            03 <span aria-hidden>—</span> Nobody in between
          </Eyebrow>
          <H2 className="text-balance sm:text-4xl">
            The money sits in a safe with the rules written on it.
          </H2>
          <Lead className="text-pretty text-muted-foreground">
            When you pay, the money does not go through us and does not reach the shopkeeper right
            away. It stays in a safe made just for that payment, which can be opened in only four
            ways. The rules are set before you pay and nobody can change them: not the shopkeeper,
            not you, not us.
          </Lead>
        </header>

        <ol className="mt-12 grid gap-4 md:grid-cols-2">
          {outcomes.map((outcome, index) => (
            <li
              key={outcome.title}
              className="flex flex-col rounded-xl border bg-card/60 p-6 backdrop-blur-sm transition-colors duration-200 hover:border-primary"
            >
              <Eyebrow className="text-primary-text">{indexLabel(index)}</Eyebrow>
              <h3 className="mt-2 text-xl font-semibold">{outcome.title}</h3>
              <p className="mt-2 text-muted-foreground italic">{outcome.example}</p>
              <p className="mt-4 border-t border-dashed pt-4 text-pretty">{outcome.result}</p>
            </li>
          ))}
        </ol>

        <div className="mt-12 max-w-3xl space-y-4">
          <h3 className="text-xl font-semibold">A dispute, told in full.</h3>
          <p className="text-pretty text-muted-foreground">
            From the moment you open it, the shopkeeper has two roads: reach an agreement with you
            (a full or partial refund) or let the arbiter decide. Meanwhile you, the shopkeeper and
            the arbiter talk in a private chat that only the three of you can read. The arbiter
            looks at what happened and splits the sum: all to you, all to the shopkeeper, or a part
            each. If no decision comes within 3 days, the money goes back to you, minus the fee.
          </p>
        </div>

        <ul className="mt-12 grid gap-4 md:grid-cols-3">
          {roles.map((role) => (
            <li key={role.who} className="rounded-xl border bg-card/40 p-6">
              <Eyebrow>{role.who}</Eyebrow>
              <ul className="mt-4 space-y-2">
                {role.can.map((item) => (
                  <li key={item} className="flex gap-2 text-sm">
                    <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-positive-text" />
                    <span>
                      <span className="sr-only">Can: </span>
                      {item}
                    </span>
                  </li>
                ))}
                {role.cannot.map((item) => (
                  <li key={item} className="flex gap-2 text-sm text-muted-foreground">
                    <X aria-hidden className="mt-0.5 size-4 shrink-0" />
                    <span>
                      <span className="sr-only">Cannot: </span>
                      {item}
                    </span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>

        <p className="mt-8 max-w-3xl text-sm text-pretty text-muted-foreground">
          The times shown (7 days to dispute, 3 for the verdict) are the standard ones. The Antigone
          Pay fee is a percentage of the amount, paid by the shopkeeper when collecting, and it does
          not apply to full refunds.
        </p>
      </div>
    </section>
  );
}
