import Link from "next/link";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Button,
  H2,
} from "@tkstudio/design-system";

const questions = [
  {
    question: "What does it cost?",
    answer:
      "1% of each payment, with a minimum of 330 sats. It is taken from what you receive when you are paid. A full refund has no fee. Customers who choose Lightning pay the Lightning fee themselves.",
  },
  {
    question: "Can Antigone hold or freeze my money?",
    answer:
      "Payments never enter an account of ours. If a customer opens a dispute, we can decide how it is split between you and them. The contract lets us send it nowhere else.",
  },
  {
    question: "What do I need to open an account?",
    answer:
      "A name and somewhere safe to write 12 recovery words. We ask for no email and no documents. Those words are the only way back into your wallet, and we can't recover them for you.",
  },
  {
    question: "Which wallets can my customers use?",
    answer:
      "The Antigone app, another Arkade wallet or a Lightning wallet. During the preview it has to be a wallet on the same test network.",
  },
  {
    question: "Are prices in euros or dollars?",
    answer:
      "Prices are in sats, the smallest unit of bitcoin. There is no conversion, so you receive the figure you charged minus the fee.",
  },
];

/** The last objections, then the page's one action. */
export function Faq() {
  return (
    <section id="faq" className="scroll-mt-16 border-t border-dashed py-20 md:py-28">
      <div className="mx-auto max-w-3xl px-4 sm:px-8">
        <H2 className="sm:text-4xl">Before you start</H2>
        <Accordion type="single" collapsible className="mt-8">
          {questions.map((item) => (
            <AccordionItem key={item.question} value={item.question}>
              <AccordionTrigger>{item.question}</AccordionTrigger>
              <AccordionContent className="text-pretty text-muted-foreground">
                {item.answer}
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>

        <div className="mt-16 rounded-xl border bg-card/60 p-8 text-center">
          <H2 className="text-balance">Make your first test charge.</H2>
          <p className="mx-auto mt-3 max-w-[44ch] text-pretty text-muted-foreground">
            Open an account, create a payment link and see what your customer sees.
          </p>
          <Button size="lg" className="mt-6" asChild>
            <Link href="/create">Create a merchant account</Link>
          </Button>
        </div>
      </div>
    </section>
  );
}
