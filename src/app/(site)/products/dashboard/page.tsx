import type { Metadata } from "next";
import Link from "next/link";

import { Button } from "@tkstudio/design-system";
import { ClosingCall } from "@/components/landing/closing-call";
import {
  DashboardLinks,
  DashboardMore,
  DashboardRefunds,
  DashboardStates,
} from "@/components/landing/dashboard-sections";
import { ProductHero } from "@/components/landing/product-hero";
import { WindowScreenshot } from "@/components/landing/screenshot";

export const metadata: Metadata = {
  title: "Dashboard",
  description:
    "Create payment links, follow each bitcoin payment until it reaches your wallet, and refund customers in a few clicks.",
};

export default function DashboardPage() {
  return (
    <>
      <ProductHero
        label="Dashboard"
        title="Every payment in one place."
        lead="Send a payment link, see when it is paid and refund a customer, from any browser. You need no website and no code."
        actions={
          <Button size="lg" asChild>
            <Link href="/create">Create a merchant account</Link>
          </Button>
        }
      >
        <WindowScreenshot
          screen="dashboard-payments"
          preload
          alt="The payments page of a café: how many need attention, wait for customers, are on hold or paid out, and the list of the latest payments."
        />
      </ProductHero>
      <DashboardLinks />
      <DashboardStates />
      <DashboardRefunds />
      <DashboardMore />
      <div className="px-4 pb-20 sm:px-8 md:pb-28">
        <ClosingCall
          title="Create your first link."
          description="Open an account and make a test payment. It runs on a test network, with bitcoin of no value."
        />
      </div>
    </>
  );
}
