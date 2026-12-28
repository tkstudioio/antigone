import type { ReactNode } from "react";

import { H1, Lead } from "@tkstudio/design-system";
import { Eyebrow } from "./section";

type Props = {
  /** The product's name. */
  label: string;
  title: string;
  lead: string;
  /** Buttons, and a notice under them if there is one. */
  actions: ReactNode;
  /** What stands beside the text: a screen or some code. */
  children: ReactNode;
};

/** Top of a product page: what it is on the left, the product itself on the right. */
export function ProductHero({ label, title, lead, actions, children }: Props) {
  return (
    <section className="relative isolate">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(42%_52%_at_82%_34%,color-mix(in_oklch,var(--chart-1)_22%,transparent),transparent_70%),radial-gradient(28%_32%_at_6%_10%,var(--glow-accent),transparent_70%)]"
      />
      <div className="mx-auto grid max-w-6xl items-center gap-12 px-4 py-16 sm:px-8 md:py-24 lg:grid-cols-2">
        <div className="min-w-0">
          <Eyebrow>{label}</Eyebrow>
          <H1 className="mt-4 text-balance sm:text-5xl">{title}</H1>
          <Lead className="mt-6 max-w-[48ch] text-pretty text-muted-foreground">{lead}</Lead>
          <div className="mt-8">{actions}</div>
        </div>
        <div className="flex min-w-0 justify-center">{children}</div>
      </div>
    </section>
  );
}
