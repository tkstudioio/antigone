"use client";

import { useState } from "react";
import type { VirtualCoin } from "@arkade-os/sdk";
import { Coins, HandCoins, Loader2, Scale } from "lucide-react";

import { ReceiptDisputeDialog } from "@/components/receipt-dispute-dialog";
import { ClaimNowButton } from "@/components/claim-now-button";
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
import type { PaymentParams } from "@/lib/contract/params";
import { buildSpend } from "@/lib/contract/spend";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { formatPrice } from "@/lib/utils";

const formatDate = (ms: number) => new Date(ms).toLocaleString("en-US");
const outpointOf = (coin: { txid: string; vout: number }) => `${coin.txid}:${coin.vout}`;

/**
 * What the buyer can do with the receipt key, for a VERIFIED contract only: release the payment to
 * the merchant now (this browser submits it to the operator; on a legacy contract version, whose
 * `release` also needs the merchant, it is signed once and the merchant co-signs), and renew the
 * coin when it is close to its batch expiry (no key needed, the renewal job does it too).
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
  const coins = useReceiptCoin(verified, view.coinOutpoint);
  const release = useBuyerRelease(view.id);
  // The page's clock at mount: good enough to show the renewal button (the hook re-checks it).
  const [now] = useState(() => Date.now());
  const claimAt = verified.params.claimAt * 1000;
  // Legacy: the payment's contract version needs the merchant's signature on `release`.
  const legacy = !verified.version.buyerOnlyRelease;

  if (view.disputeOpened) {
    return (
      <Alert action="muted">
        <Scale />
        <AlertTitle>Dispute opened</AlertTitle>
        <AlertDescription>
          The payment is in the arbiter&apos;s contract. If nobody decides before{" "}
          {formatDate(verified.params.arbitrateBy * 1000)}, it is refunded to you minus the gateway
          fee.
        </AlertDescription>
      </Alert>
    );
  }
  if (coins.isPending) return <Skeleton className="h-32 w-full" />;
  const coin = coins.data?.coin ?? null;
  const funded = coins.data?.funded ?? [];
  const paidTwice = funded.length > 1 && (
    <PaidMoreThanOnce funded={funded} current={coin} claimAt={claimAt} />
  );
  if (coins.isError || !coin) {
    return (
      <Alert action="muted">
        <AlertTitle>No coin to act on</AlertTitle>
        <AlertDescription>
          {coins.isError
            ? "The Arkade operator could not be reached from this browser. Try again later."
            : "The Arkade operator reports no unspent coin this receipt can identify as the payment's. If you paid, contact the merchant."}
          {paidTwice}
        </AlertDescription>
      </Alert>
    );
  }

  const outpoint = outpointOf(coin);
  const expiresAt = coin.expiresAt?.getTime() ?? null;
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
          {formatPrice(coin.value)} in the contract
          {expiresAt !== null && `, batch expiry ${formatDate(expiresAt)}`}.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {paidTwice}
        {view.status === "paid" &&
          (legacy && view.buyerRelease ? (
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
                      {legacy
                        ? `Your browser signs this release of the contract (${formatPrice(coin.value)}). Once the merchant co-signs, it cannot be undone.`
                        : `Your browser signs this release of the contract (${formatPrice(coin.value)}) and sends it to the Arkade operator. The merchant is paid at once and it cannot be undone.`}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <ReleaseOutputs params={verified.params} coin={coin} />
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      action="positive"
                      onClick={() => release.mutate({ verified, outpoint, privateKey })}
                    >
                      {legacy ? "Sign the release" : "Release now"}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          ))}
        {view.status === "paid" &&
          (claimAt > now ? (
            <div className="space-y-2">
              <p className="text-sm">
                Something wrong with your order? You can open a dispute until {formatDate(claimAt)}.
              </p>
              <ReceiptDisputeDialog
                paymentId={view.id}
                verified={verified}
                coin={coin}
                outpoint={outpoint}
                privateKey={privateKey}
              />
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">
                The dispute window ended on {formatDate(claimAt)}: the payment is released to the
                merchant automatically. You can also settle it now (no key needed).
              </p>
              <ClaimNowButton
                paymentId={view.id}
                verified={verified}
                outpoint={outpoint}
                label="Settle now"
              />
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

/** The outputs of the release this browser will sign, from the verified contract and this coin. */
function ReleaseOutputs({ params, coin }: { params: PaymentParams; coin: VirtualCoin }) {
  let outputs: { script: string; amount: number }[];
  try {
    outputs = buildSpend("release", { params, vtxo: coin }).outputs;
  } catch {
    return (
      <p className="text-sm text-negative">
        This coin cannot be released (it is not funded): nothing will be signed.
      </p>
    );
  }
  const label = (script: string) =>
    script === params.merchantScript
      ? "To the merchant"
      : script === params.feeScript
        ? "Gateway fee"
        : script === params.buyerRefundScript
          ? "Back to your refund address (overpayment)"
          : "Other";
  return (
    <dl className="space-y-1 text-sm">
      {outputs.map((out, i) => (
        <div key={i} className="flex justify-between gap-4">
          <dt className="text-muted-foreground">{label(out.script)}</dt>
          <dd className="font-medium">{formatPrice(out.amount)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** More than one funded coin at the contract: the buyer paid more than once. */
function PaidMoreThanOnce({
  funded,
  current,
  claimAt,
}: {
  funded: VirtualCoin[];
  current: VirtualCoin | null;
  claimAt: number;
}) {
  return (
    <Alert action="negative" className="mt-2">
      <Coins />
      <AlertTitle>You paid more than once</AlertTitle>
      <AlertDescription>
        <p>
          The contract holds {funded.length} payments. Ask the merchant to refund the others before{" "}
          {formatDate(claimAt)}: after that they are released to the merchant with this one.
        </p>
        <ul className="space-y-1">
          {funded.map((c) => (
            <li key={outpointOf(c)}>
              {formatPrice(c.value)}{" "}
              <span className="font-mono text-xs break-all">{outpointOf(c)}</span>
              {current && outpointOf(c) === outpointOf(current) && " (this payment's)"}
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}
