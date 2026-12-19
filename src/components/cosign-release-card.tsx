"use client";

import { Alert, AlertDescription, AlertTitle, Button } from "@tkstudio/design-system";
import { RefreshCw } from "lucide-react";

import { useCosignRelease } from "@/hooks/payments";
import type { StoredBuyerRelease } from "@/lib/backend/query-payments";
import { ReleaseStaleCoinError } from "@/lib/contract/spend";
import type { VerifiedPayment } from "@/lib/contract/verify";

/**
 * The customer confirmed everything is fine: one button to be paid now instead of after the review
 * period. It sits in the status hero's actions slot. This browser rebuilds the payout from the
 * verified contract, refuses a customer transaction that differs from it in any input or output,
 * and signs only its own build. Disabled until the payment is verified.
 */
export function CosignReleaseCard({
  paymentId,
  verified,
  outpoint,
  buyerRelease,
}: {
  paymentId: string;
  verified: VerifiedPayment | null;
  outpoint: string;
  buyerRelease: StoredBuyerRelease;
}) {
  const release = useCosignRelease(paymentId);

  return (
    <div className="flex w-full flex-col gap-3">
      {release.error instanceof ReleaseStaleCoinError && (
        <Alert action="muted" icon={<RefreshCw />}>
          <AlertTitle>The customer must confirm again</AlertTitle>
          <AlertDescription>
            The payment was renewed after they confirmed, so their confirmation no longer applies.
            Nothing was paid out. They can confirm again from their receipt; otherwise you are paid
            automatically when the review period ends.
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          action="positive"
          loading={release.isPending}
          disabled={!verified}
          onClick={() => verified && release.mutate({ verified, outpoint, buyerRelease })}
        >
          Get paid now
        </Button>
        {!verified && (
          <p className="text-xs text-muted-foreground">Available once this payment is verified.</p>
        )}
      </div>
    </div>
  );
}
