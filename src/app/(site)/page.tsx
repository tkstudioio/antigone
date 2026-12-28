import type { Metadata } from "next";

import { Faq } from "@/components/landing/faq";
import { Hero } from "@/components/landing/hero";
import { Lightning } from "@/components/landing/lightning";
import { Protection } from "@/components/landing/protection";
import { WaysToSell } from "@/components/landing/ways-to-sell";

export const metadata: Metadata = {
  title: { absolute: "Antigone Pay: bitcoin and Lightning payments for merchants" },
  description:
    "Take bitcoin payments from your phone or your website, straight to your own wallet. Customers can pay with Lightning and have 7 days to report a problem.",
};

/** The homepage. It addresses merchants, and sends each to the product for the way they sell. */
export default function Home() {
  return (
    <>
      <Hero />
      <WaysToSell />
      <Lightning />
      <Protection />
      <Faq />
    </>
  );
}
