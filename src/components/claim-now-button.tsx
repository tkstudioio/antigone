"use client";

import { HandCoins, Loader2 } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { useClaimCoin } from "@/hooks/payments";
import type { VerifiedPayment } from "@/lib/contract/verify";

/**
 * Claim one coin now, with no key, after the dispute window (the tick does the same every 15
 * minutes; this button makes collecting independent of it). Disabled without a verified contract;
 * the hook refuses before `claimAt` and for a disputed coin.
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
  if (hideBeforeClaimAt && (!verified || now < verified.params.claimAt * 1000)) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      action="positive"
      disabled={!verified || claim.isPending}
      title="The dispute window is over: pay the merchant now (amount − fee), without waiting for the scheduled job. No key needed."
      onClick={() => verified && claim.mutate({ verified, outpoint })}
    >
      {claim.isPending ? <Loader2 className="animate-spin" /> : <HandCoins />}
      {label}
    </Button>
  );
}
