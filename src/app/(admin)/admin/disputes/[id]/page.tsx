import { Suspense } from "react";
import type { Metadata } from "next";

import { AdminDisputeDetail } from "@/components/admin-dispute-detail";
import { Skeleton } from "@/components/ui/skeleton";

export const metadata: Metadata = { title: "Dispute" };

// Thin: the params promise is read inside the client component, behind Suspense.
export default function AdminDisputePage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <AdminDisputeDetail params={params} />
    </Suspense>
  );
}
