"use client";

import { Button } from "@tkstudio/design-system";
import { Check, Undo2 } from "lucide-react";

import { useFallbackCoin } from "@/hooks/payments";
import type { VerifiedPayment } from "@/lib/contract/verify";

/**
 * "Get my refund now": sends a payment nobody decided on back to the buyer after the reviewer's
 * deadline, with no key. The scheduled job does the same; this keeps the refund independent of it.
 * Render it only once the VERIFIED `arbitrateBy` has passed and a coin sits at the disputed contract.
 */
export function FallbackNowButton({
  paymentId,
  verified,
  outpoint,
}: {
  paymentId: string;
  verified: VerifiedPayment;
  outpoint: string;
}) {
  const fallback = useFallbackCoin(paymentId);
  return (
    <div className="flex flex-col items-start gap-1.5">
      <Button
        size="sm"
        variant="outline"
        action="positive"
        loading={fallback.isPending}
        onClick={() => fallback.mutate({ verified, outpoint })}
      >
        {!fallback.isPending && <Undo2 />}
        Get my refund now
      </Button>
      {fallback.isSuccess && (
        <p className="flex items-center gap-1 text-xs text-positive-text">
          <Check className="size-3" aria-hidden />
          {fallback.data.kind === "submitted" ? "Sent just now" : "Already sent back to you"}
        </p>
      )}
    </div>
  );
}
