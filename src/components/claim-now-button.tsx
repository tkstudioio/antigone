"use client";

import { useState } from "react";
import { Button } from "@tkstudio/design-system";
import { Check, HandCoins } from "lucide-react";

import { formatDateTime } from "@/components/common/format";
import { useClaimCoin } from "@/hooks/payments";
import type { VerifiedPayment } from "@/lib/contract/verify";

/**
 * Pay out one payment now, with no key, after the review period (the scheduled job does the same
 * every 15 minutes; this button makes collecting independent of it). Disabled without a verified
 * contract; before the period ends it is disabled with the date instead of failing. The hook still
 * refuses a disputed coin.
 */
export function ClaimNowButton({
  paymentId,
  verified,
  outpoint,
  label = "Claim now",
  hideBeforeClaimAt = false,
}: {
  paymentId: string;
  verified: VerifiedPayment | null;
  outpoint: string;
  label?: string;
  /** Render nothing until the verified `claimAt` (by this browser's clock at mount). */
  hideBeforeClaimAt?: boolean;
}) {
  const claim = useClaimCoin(paymentId);
  const [now] = useState(() => Date.now());
  const opensAt = verified ? verified.params.claimAt * 1000 : null;
  const early = opensAt !== null && now < opensAt;
  if (hideBeforeClaimAt && (!verified || early)) return null;
  return (
    <div className="flex flex-col items-start gap-1.5">
      <Button
        size="sm"
        variant="outline"
        action="positive"
        loading={claim.isPending}
        disabled={!verified || early}
        onClick={() => verified && claim.mutate({ verified, outpoint })}
      >
        {!claim.isPending && <HandCoins />}
        {label}
      </Button>
      {early && opensAt !== null && (
        <p className="text-xs text-muted-foreground">
          Opens {formatDateTime(new Date(opensAt).toISOString())}
        </p>
      )}
      {claim.isSuccess && (
        <p className="flex items-center gap-1 text-xs text-positive-text">
          <Check className="size-3" aria-hidden />
          {claim.data.kind === "submitted" ? "Paid out just now" : "Already paid out"}
        </p>
      )}
    </div>
  );
}
