"use client";

import { useState } from "react";
import { HandCoins, Loader2 } from "lucide-react";

import { RenewNowButton } from "@/components/renew-now-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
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
import { useBuyerRelease, useReceiptCoin, type CheckoutView } from "@/hooks/checkout";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { formatPrice } from "@/lib/utils";

const formatDate = (ms: number) => new Date(ms).toLocaleString("en-US");

/**
 * What the buyer can do with the receipt key, for a VERIFIED contract only: release the payment to
 * the merchant now (signed once, the merchant co-signs and submits), and renew the coin when it is
 * close to its batch expiry (no key needed, the renewal job does it too).
 */
export function ReceiptReleaseCard({
  view,
  verified,
  privateKey,
}: {
  view: CheckoutView;
  verified: VerifiedPayment;
  privateKey: string;
}) {
  const coin = useReceiptCoin(verified, view.coinOutpoint);
  const release = useBuyerRelease(view.id);
  // The page's clock at mount: good enough to show the renewal button (the hook re-checks it).
  const [now] = useState(() => Date.now());
  const claimAt = verified.params.claimAt * 1000;

  if (coin.isPending) return <Skeleton className="h-32 w-full" />;
  if (coin.isError || !coin.data) {
    return (
      <Alert action="muted">
        <AlertTitle>No coin to act on</AlertTitle>
        <AlertDescription>
          {coin.isError
            ? "The Arkade operator could not be reached from this browser. Try again later."
            : "The Arkade operator reports no unspent coin this receipt can identify as the payment's. If you paid, contact the merchant."}
        </AlertDescription>
      </Alert>
    );
  }

  const outpoint = `${coin.data.txid}:${coin.data.vout}`;
  const expiresAt = coin.data.expiresAt?.getTime() ?? null;
  const renewOpens = expiresAt === null ? null : expiresAt - verified.params.renewalWindow * 1000;
  const renewable = renewOpens !== null && renewOpens <= now;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <HandCoins />
          Your payment
        </CardTitle>
        <CardDescription>
          {formatPrice(coin.data.value)} in the contract
          {expiresAt !== null && `, batch expiry ${formatDate(expiresAt)}`}.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {view.status === "paid" &&
          (view.buyerRelease ? (
            <div className="space-y-2">
              <p className="text-sm">
                You released this payment. The merchant collects it when they co-sign; otherwise it
                is released to them automatically on {formatDate(claimAt)}.
              </p>
              <Button
                size="sm"
                variant="outline"
                action="muted"
                disabled={release.isPending}
                onClick={() => release.mutate({ verified, outpoint, privateKey })}
              >
                {release.isPending && <Loader2 className="animate-spin" />}
                Sign the release again
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-sm">
                Received what you ordered? Release the payment to the merchant now instead of on{" "}
                {formatDate(claimAt)}. After that you can no longer open a dispute.
              </p>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button action="positive" disabled={release.isPending}>
                    {release.isPending && <Loader2 className="animate-spin" />}
                    Release now
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Release the payment to the merchant?</AlertDialogTitle>
                    <AlertDialogDescription>
                      Your browser signs the release of this contract: the merchant gets the amount
                      minus the gateway fee, and any overpayment above 330 sats comes back to your
                      refund address. Once the merchant co-signs, it cannot be undone.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      action="positive"
                      onClick={() => release.mutate({ verified, outpoint, privateKey })}
                    >
                      Sign the release
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          ))}
        {renewable ? (
          <div className="space-y-2">
            <p className="text-sm">
              The coin is close to its batch expiry. It is renewed automatically; you can also renew
              it now (no key needed, it waits for the operator&apos;s next batch).
            </p>
            <RenewNowButton paymentId={view.id} verified={verified} outpoint={outpoint} />
          </div>
        ) : (
          renewOpens !== null && (
            <p className="text-xs text-muted-foreground">Renewal opens {formatDate(renewOpens)}.</p>
          )
        )}
      </CardContent>
    </Card>
  );
}
