import { Suspense } from "react";
import type { Metadata } from "next";

import { Receipt } from "@/components/receipt";
import { Skeleton } from "@/components/ui/skeleton";

export const metadata: Metadata = { title: "Receipt", robots: { index: false, follow: false } };

// Thin: the params promise is read inside the client component, behind Suspense. The buyer key is
// read from the URL fragment in the browser only (it never reaches the server).
export default function ReceiptPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <Receipt params={params} />
    </Suspense>
  );
}
