import type { Metadata } from "next";

import { Faq } from "@/components/landing/faq";
import { Hero } from "@/components/landing/hero";
import { Integrate } from "@/components/landing/integrate";
import { Lightning } from "@/components/landing/lightning";
import { Pos } from "@/components/landing/pos";
import { Protection } from "@/components/landing/protection";
import { SiteFooter } from "@/components/landing/site-footer";
import { SiteHeader } from "@/components/landing/site-header";

export const metadata: Metadata = {
  title: { absolute: "Antigone Pay: bitcoin and Lightning payments for merchants" },
  description:
    "Take bitcoin payments from your phone or your website, straight to your own wallet. Customers can pay with Lightning and have 7 days to report a problem.",
};

/** Public landing page. It addresses merchants, and its one action is opening an account. */
export default function Home() {
  return (
    <div className="min-h-screen overflow-x-clip">
      <SiteHeader />
      <main>
        <Hero />
        <Pos />
        <Lightning />
        <Integrate />
        <Protection />
        <Faq />
      </main>
      <SiteFooter />
    </div>
  );
}
