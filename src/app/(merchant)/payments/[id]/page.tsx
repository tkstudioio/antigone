import { Suspense } from "react";
import type { Metadata } from "next";

import { PaymentDetail } from "@/components/payment-detail";
import { Skeleton } from "@/components/ui/skeleton";

export const metadata: Metadata = { title: "Payment" };

// Thin: the params promise is read inside the client component, behind Suspense. The payment is
// loaded and its contract verified in the browser, against the key held there.
export default function PaymentPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <PaymentDetail params={params} />
    </Suspense>
  );
}
