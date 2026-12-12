"use client";

import { Loader2, RefreshCw, Scale } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useAcceptPartialRefund,
  useOfferCoin,
  useRefundOffer,
  type CheckoutView,
} from "@/hooks/checkout";
import { ReleaseMismatchError, ReleaseStaleCoinError, buildSpend } from "@/lib/contract/spend";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { formatPrice } from "@/lib/utils";

/**
 * The merchant offered a partial refund. Shown for a VERIFIED contract only. This browser reads the
 * coin from the Arkade operator, rebuilds the refund from the merchant's share, and lists its exact
 * outputs; accepting rebuilds it once more, requires the merchant's signed transactions to be
 * exactly that build, signs its own and submits. Nothing is trusted from the gateway.
 */
export function ReceiptRefundOfferCard({
  view,
  verified,
  privateKey,
}: {
  view: CheckoutView;
  verified: VerifiedPayment;
  privateKey: string;
}) {
  const offer = useRefundOffer(view.id, view.refundOffer !== null);
  const coin = useOfferCoin(verified, view.coinOutpoint);
  const accept = useAcceptPartialRefund(view.id);

  const noCoin = view.coinOutpoint === null;
  if (offer.isPending || (coin.isPending && !noCoin)) return <Skeleton className="h-32 w-full" />;
  if (offer.isError || !offer.data || noCoin || coin.isError || !coin.data) {
    return (
      <Alert action="muted">
        <Scale />
        <AlertTitle>The merchant offered a partial refund</AlertTitle>
        <AlertDescription>
          It could not be checked right now (the offer or the Arkade operator could not be reached,
          or the coin already moved). Try again later.
        </AlertDescription>
      </Alert>
    );
  }

  const { params } = verified;
  let outputs: { script: string; amount: number }[] | null = null;
  try {
    outputs = buildSpend("partialRefund", {
      params,
      vtxo: coin.data.coin,
      at: coin.data.at,
      split: { merchantShare: offer.data.merchantShare },
    }).outputs;
  } catch {
    // The contract would refuse this split: nothing can be accepted.
  }
  const label = (script: string) =>
    script === params.merchantScript
      ? "To the merchant"
      : script === params.buyerRefundScript
        ? "Back to your refund address"
        : "Gateway fee";
  const outpoint = `${coin.data.coin.txid}:${coin.data.coin.vout}`;
  const mismatch = accept.error instanceof ReleaseMismatchError ? accept.error : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Scale />
          The merchant offered a partial refund
        </CardTitle>
        <CardDescription>
          {coin.data.at === "disputed"
            ? "This settles your dispute without the arbiter. "
            : "Accepting settles this payment now: you keep the dispute right only until you accept. "}
          Your browser rebuilt the refund from the verified contract and the coin; these are its
          exact outputs, and it signs only that.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {outputs ? (
          <dl className="space-y-1 text-sm">
            {outputs.map((out, i) => (
              <div key={i} className="flex justify-between gap-4">
                <dt className="text-muted-foreground">{label(out.script)}</dt>
                <dd className="font-medium">{formatPrice(out.amount)}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-sm text-negative">
            This offer is not a refund the contract allows: nothing will be signed.
          </p>
        )}
        {mismatch && (
          <Alert action={mismatch instanceof ReleaseStaleCoinError ? "muted" : "negative"}>
            <RefreshCw />
            <AlertTitle>
              {mismatch instanceof ReleaseStaleCoinError
                ? "The merchant must sign again"
                : "This offer does not match the refund shown"}
            </AlertTitle>
            <AlertDescription>
              {mismatch instanceof ReleaseStaleCoinError
                ? "The coin changed since the merchant signed (it was renewed), so their offer no longer applies. Ask the merchant to send a new one. Nothing was signed."
                : "The merchant's signed transaction is not the one this browser builds. Nothing was signed."}
            </AlertDescription>
          </Alert>
        )}
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button action="positive" disabled={!outputs || accept.isPending}>
              {accept.isPending && <Loader2 className="animate-spin" />}
              Accept partial refund
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Accept this partial refund?</AlertDialogTitle>
              <AlertDialogDescription>
                Your browser signs and submits these outputs together with the merchant&apos;s
                signature. It cannot be undone, and the payment is then settled.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {outputs && (
              <dl className="space-y-1 text-sm">
                {outputs.map((out, i) => (
                  <div key={i} className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">{label(out.script)}</dt>
                    <dd className="font-medium">{formatPrice(out.amount)}</dd>
                  </div>
                ))}
              </dl>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <Button
                action="positive"
                onClick={() =>
                  outputs &&
                  accept.mutate({
                    verified,
                    outpoint,
                    offer: offer.data,
                    privateKey,
                    expected: outputs,
                  })
                }
              >
                Sign and accept
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  );
}
