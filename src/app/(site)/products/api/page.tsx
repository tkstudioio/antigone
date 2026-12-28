import type { Metadata } from "next";
import Link from "next/link";
import { BookOpen } from "lucide-react";

import { Button } from "@tkstudio/design-system";
import {
  ApiGuides,
  ApiIncluded,
  ApiShipping,
  ApiSteps,
  createPaymentRequest,
} from "@/components/landing/api-sections";
import { ClosingCall } from "@/components/landing/closing-call";
import { CodeBlock } from "@/components/landing/code-block";
import { ProductHero } from "@/components/landing/product-hero";

export const metadata: Metadata = {
  title: "Bitcoin payments API",
  description:
    "Take bitcoin and Lightning payments on your website with one API call, a hosted payment page and signed webhooks.",
};

export default function ApiPage() {
  return (
    <>
      <ProductHero
        label="API"
        title="One call creates the payment. We host the rest."
        lead="Add bitcoin to the checkout you already have. Your server creates the payment, the customer pays on our page, and the money goes to your own wallet."
        actions={
          <div className="flex flex-wrap gap-3">
            <Button size="lg" asChild>
              <Link href="/docs/quickstart">
                <BookOpen aria-hidden />
                Open the quickstart
              </Link>
            </Button>
            <Button variant="outline" action="primary" size="lg" asChild>
              <Link href="/create">Create an account</Link>
            </Button>
          </div>
        }
      >
        <div className="w-full min-w-0">
          <CodeBlock label="Your server creates the payment" code={createPaymentRequest} />
        </div>
      </ProductHero>
      <ApiSteps />
      <ApiIncluded />
      <ApiShipping />
      <ApiGuides />
      <div className="px-4 pb-20 sm:px-8 md:pb-28">
        <ClosingCall
          title="Get your first API key."
          description="Open an account, create a key and make a test payment. It runs on a test network, with bitcoin of no value."
        />
      </div>
    </>
  );
}
