import { Suspense } from "react";
import type { Metadata } from "next";

import { Checkout } from "@/components/checkout";
import { Skeleton } from "@/components/ui/skeleton";

export const metadata: Metadata = { title: "Checkout", robots: { index: false, follow: false } };

// Thin on purpose: the params promise is read inside the client component, behind Suspense, so the
// shell stays static. Everything about the payment is loaded and verified in the browser.
export default function PayPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <Checkout params={params} />
    </Suspense>
  );
}
