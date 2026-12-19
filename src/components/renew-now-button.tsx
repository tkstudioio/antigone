"use client";

import { Button } from "@tkstudio/design-system";
import { RefreshCw } from "lucide-react";

import { useRenewCoin } from "@/hooks/payments";
import type { VerifiedPayment } from "@/lib/contract/verify";

/**
 * Renew one coin now, with no key (the renewal job does the same every 15 minutes). It waits for the
 * operator's next batch, so it can take about a minute. Disabled without a verified contract; the
 * hook refuses before the coin's renewal window and when the operator charges a fee.
 */
export function RenewNowButton({
  paymentId,
  verified,
  outpoint,
}: {
  paymentId: string;
  verified: VerifiedPayment | null;
  outpoint: string;
}) {
  const renew = useRenewCoin(paymentId);
  return (
    <Button
      size="sm"
      variant="outline"
      action="muted"
      loading={renew.isPending}
      disabled={!verified}
      title="Keep the coin alive in a new batch before its expiry. Allowed in the last renewal window only; free on mutinynet there."
      onClick={() => verified && renew.mutate({ verified, outpoint })}
    >
      {!renew.isPending && <RefreshCw />}
      {renew.isPending ? "Waiting for the next batch…" : "Renew now"}
    </Button>
  );
}
