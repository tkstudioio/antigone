"use client";

import { HandCoins, Loader2, RefreshCw } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useCosignRelease } from "@/hooks/payments";
import type { StoredBuyerRelease } from "@/lib/backend/query-payments";
import { ReleaseStaleCoinError } from "@/lib/contract/spend";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { formatPrice } from "@/lib/utils";

/**
 * The buyer signed a release: co-sign it to get paid now instead of after the dispute window. This
 * browser rebuilds the release from the verified contract and the coin, refuses a buyer
 * transaction that differs from it in any input or output, and signs only its own build.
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
  const { amount, fee } = verified?.params ?? { amount: 0, fee: 0 };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <HandCoins />
          The buyer released this payment
        </CardTitle>
        <CardDescription>
          Co-sign to receive it now instead of after the dispute window.
          {verified &&
            ` You get at least ${formatPrice(amount - fee)} (the amount minus the gateway fee of ${formatPrice(
              fee
            )}); an overpayment above 330 sats goes back to the buyer.`}{" "}
          Your browser rebuilds the release from the verified contract and signs only that.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {release.error instanceof ReleaseStaleCoinError && (
          <Alert action="muted">
            <RefreshCw />
            <AlertTitle>The buyer must sign again</AlertTitle>
            <AlertDescription>
              The coin changed since the buyer signed (it was renewed), so their release no longer
              applies. Nothing was signed. The buyer can sign again from their receipt; otherwise
              the payment is released to you automatically after the dispute window.
            </AlertDescription>
          </Alert>
        )}
        <Button
          action="positive"
          disabled={!verified || release.isPending}
          onClick={() => verified && release.mutate({ verified, outpoint, buyerRelease })}
        >
          {release.isPending && <Loader2 className="animate-spin" />}
          Co-sign and release
        </Button>
      </CardContent>
    </Card>
  );
}
