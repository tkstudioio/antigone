import type { Metadata } from "next";

import { Buyers } from "@/components/landing/buyers";
import { Hero } from "@/components/landing/hero";
import { Integrate } from "@/components/landing/integrate";
import { Pos } from "@/components/landing/pos";
import { Safety } from "@/components/landing/safety";
import { SiteFooter } from "@/components/landing/site-footer";
import { SiteHeader } from "@/components/landing/site-header";

export const metadata: Metadata = {
  title: { absolute: "Antigone Pay" },
  description:
    "Pay and get paid in bitcoin with nobody in between: an app for those who pay, a point of sale on your phone for cafés and shops, an API for those who sell online. With disputes and refunds guaranteed by the rules of the payment.",
};

/** Public landing page: what Antigone Pay is, for buyers, shops and developers. */
export default function Home() {
  return (
    <div className="min-h-screen overflow-x-clip">
      <SiteHeader />
      <main>
        <Hero />
        <Buyers />
        <Safety />
        <Pos />
        <Integrate />
      </main>
      <SiteFooter />
    </div>
  );
}
