import type { Metadata } from "next";
import Link from "next/link";

import { Button } from "@tkstudio/design-system";
import { AppCharge, AppCustomers, AppWallet } from "@/components/landing/app-sections";
import { ClosingCall } from "@/components/landing/closing-call";
import { ProductHero } from "@/components/landing/product-hero";
import { Screenshot } from "@/components/landing/screenshot";

export const metadata: Metadata = {
  title: "Mobile app",
  description:
    "Charge in bitcoin from your phone: add up the order, show a QR code and see the payment arrive. The iPhone app is in closed alpha.",
};

export default function AppPage() {
  return (
    <>
      <ProductHero
        label="Mobile app"
        title="Your phone is the till."
        lead="Add up the order, show a code and see the payment arrive. The money goes to a wallet that is only yours."
        actions={
          <>
            <Button size="lg" asChild>
              <Link href="/create">Create a merchant account</Link>
            </Button>
            <p className="mt-8 max-w-[56ch] border-l-2 border-primary pl-4 text-sm text-pretty text-muted-foreground">
              The iPhone app is in closed alpha: we send the invitations. Today you can charge at
              the counter from{" "}
              <Link
                href="/products/dashboard"
                className="font-medium text-primary-text underline underline-offset-4"
              >
                the dashboard
              </Link>
              , in your phone&apos;s browser.
            </p>
          </>
        }
      >
        <Screenshot
          screen="app-pos-qr"
          preload
          alt="The merchant's phone: a charge of 6,100 sats with its QR code, waiting for the customer."
          className="w-60 sm:w-72"
        />
      </ProductHero>
      <AppCharge />
      <AppCustomers />
      <AppWallet />
      <div className="px-4 pb-20 sm:px-8 md:pb-28">
        <ClosingCall
          title="Start on the website."
          description="Open your account here and make a test charge. The same account opens in the app with its 12 words and passphrase."
        />
      </div>
    </>
  );
}
