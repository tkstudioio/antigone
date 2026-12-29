"use client";

import { RefreshCw, Scale } from "lucide-react";

import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  AlertTitle,
  Amount,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Skeleton,
} from "@tkstudio/design-system";
import { DetailList, DetailRow } from "@/components/common/detail-row";
import { PaymentItemsList } from "@/components/payment-items-list";
import { formatWhen } from "@/components/receipt-presentation";
import {
  useAcceptPartialRefund,
  useOfferCoin,
  useRefundOffer,
  type CheckoutView,
} from "@/hooks/checkout";
import { ReleaseMismatchError, ReleaseStaleCoinError, buildSpend } from "@/lib/contract/spend";
import type { VerifiedPayment } from "@/lib/contract/verify";
import type { RatedAmount } from "@/lib/amount-unit";
import { refundBreakdown } from "@/lib/payment-items";
import { formatPrice } from "@/lib/utils";

/**
 * The merchant offered a partial refund. Shown for a VERIFIED contract only. This browser reads the
 * coin from the Arkade operator, rebuilds the refund from the merchant's share, and shows its exact
 * split; accepting rebuilds it once more, requires the merchant's signed transactions to be
 * exactly that build, signs its own and submits. Nothing is trusted from the gateway.
 */
export function ReceiptRefundOfferCard({
  view,
  verified,
  privateKey,
  merchant,
  rated = null,
}: {
  view: CheckoutView;
  verified: VerifiedPayment;
  privateKey: string;
  merchant: string;
  /** A priced payment's verified rate; without it its offer shows sats alone. */
  rated?: RatedAmount | null;
}) {
  const offer = useRefundOffer(view.id, view.refundOffer !== null);
  const coin = useOfferCoin(verified, view.coinOutpoint);
  const accept = useAcceptPartialRefund(view.id);

  if (offer.isPending || coin.isPending) return <Skeleton className="h-32 w-full" />;
  if (offer.isError || !offer.data || coin.isError || !coin.data) {
    return (
      <Alert action="muted" icon={<Scale />}>
        <AlertTitle>{merchant} offered you a refund</AlertTitle>
        <AlertDescription className="space-y-2">
          <p>It could not be checked right now. Try again in a moment.</p>
          <Button
            type="button"
            variant="outline"
            action="muted"
            size="sm"
            onClick={() => {
              void offer.refetch();
              void coin.refetch();
            }}
          >
            Check again
          </Button>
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
  const sum = (script: string) =>
    (outputs ?? []).filter((o) => o.script === script).reduce((total, o) => total + o.amount, 0);
  const toYou = sum(params.buyerRefundScript);
  const toMerchant = sum(params.merchantScript);
  const fee = sum(params.feeScript);
  // What the merchant says the refund is for: shown only when it adds up to exactly what this
  // browser's own build pays back (a note, never a reason to trust the amount).
  const offeredItems = outputs
    ? refundBreakdown(view.items, view.refundOffer?.items, toYou, rated ?? undefined)
    : null;
  const outpoint = `${coin.data.coin.txid}:${coin.data.coin.vout}`;
  const mismatch = accept.error instanceof ReleaseMismatchError ? accept.error : null;
  const underReview = coin.data.at === "disputed";

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Scale className="size-5" />
          {merchant} offered you a refund
        </CardTitle>
        <CardDescription>
          {outputs
            ? underReview
              ? "Accepting settles the problem you reported without waiting for the reviewer."
              : "Accepting settles this payment now."
            : "This offer cannot be accepted: nothing will be changed."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {outputs && (
          <>
            <div className="space-y-1">
              <Amount>{formatPrice(toYou)}</Amount>
              <p className="text-sm text-muted-foreground">back to you</p>
            </div>
            {offeredItems && (
              <div>
                <p className="text-sm text-muted-foreground">{merchant} says it is for:</p>
                <PaymentItemsList
                  items={view.items.filter((_, i) => offeredItems.some((r) => r.index === i))}
                  refunds={offeredItems.map((r, position) => ({ ...r, index: position }))}
                  priced={
                    view.price
                      ? { price: view.price, amount: params.amount, unit: "currency" }
                      : null
                  }
                  refundLabel="back"
                />
              </div>
            )}
            <DetailList>
              <DetailRow label={`${merchant} keeps`}>{formatPrice(toMerchant)}</DetailRow>
              {fee > 0 && <DetailRow label="Service fee">{formatPrice(fee)}</DetailRow>}
            </DetailList>
          </>
        )}
        {mismatch && (
          <Alert
            action={mismatch instanceof ReleaseStaleCoinError ? "muted" : "negative"}
            icon={<RefreshCw />}
          >
            <AlertTitle>
              {mismatch instanceof ReleaseStaleCoinError
                ? `${merchant} needs to send the offer again`
                : "This offer does not match what is shown"}
            </AlertTitle>
            <AlertDescription>
              {mismatch instanceof ReleaseStaleCoinError
                ? "Your payment was refreshed since the offer was made, so it no longer applies. Ask the merchant for a new one. Nothing was changed."
                : "Nothing was changed. Do not accept it; ask the merchant for a new offer."}
            </AlertDescription>
          </Alert>
        )}
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button
              action="positive"
              className="w-full sm:w-auto"
              disabled={!outputs}
              loading={accept.isPending}
            >
              Accept refund
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Accept this refund?</AlertDialogTitle>
              <AlertDialogDescription>
                You get {formatPrice(toYou)} back and {merchant} gets {formatPrice(toMerchant)}.
                This settles the payment and cannot be undone.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="flex-col-reverse sm:flex-row">
              <AlertDialogCancel asChild>
                <Button variant="outline" action="muted">
                  Not now
                </Button>
              </AlertDialogCancel>
              <AlertDialogAction asChild>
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
                  Accept refund
                </Button>
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <p className="text-sm text-muted-foreground">
          {underReview
            ? "If you do nothing, the independent reviewer still decides."
            : `If you do nothing, the offer stays open: your payment is protected until ${formatWhen(
                params.claimAt * 1000
              )}, then ${merchant} is paid.`}
        </p>
      </CardContent>
    </Card>
  );
}
