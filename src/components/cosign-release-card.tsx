"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tkstudio/design-system";
import { HandCoins, RefreshCw } from "lucide-react";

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
          <HandCoins className="size-4 text-positive-text" aria-hidden />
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
      <CardContent className="flex flex-col gap-4">
        {release.error instanceof ReleaseStaleCoinError && (
          <Alert action="muted" icon={<RefreshCw />}>
            <AlertTitle>The buyer must sign again</AlertTitle>
            <AlertDescription>
              The coin changed since the buyer signed (it was renewed), so their release no longer
              applies. Nothing was signed. The buyer can sign again from their receipt; otherwise
              the payment is released to you automatically after the dispute window.
            </AlertDescription>
          </Alert>
        )}
        <div className="flex flex-col items-start gap-2">
          <Button
            action="positive"
            loading={release.isPending}
            disabled={!verified}
            onClick={() => verified && release.mutate({ verified, outpoint, buyerRelease })}
          >
            Co-sign and release
          </Button>
          {!verified && (
            <p className="text-xs text-muted-foreground">
              Available once the contract is verified in this browser.
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
