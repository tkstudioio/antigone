"use client";

import { useState } from "react";
import { Loader2, RefreshCw, TimerReset, Wallet } from "lucide-react";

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
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LightningSend } from "@/components/lightning-send";
import { Skeleton } from "@/components/ui/skeleton";
import { useRefundWallet } from "@/hooks/refund-wallet";
import type { OperatorInfo } from "@/lib/ark/operator";
import { parseDestination } from "@/lib/ark/payment-uri";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { refundsToBuyerKey } from "@/lib/refund-wallet";
import { formatPrice } from "@/lib/utils";

const errorMessage = (err: unknown, fallback: string) =>
  err instanceof Error && err.message ? err.message : fallback;

/**
 * The buyer's refund wallet: refunds of this payment arrive at the default Arkade address of the
 * receipt key, so the receipt code is also the key to that money. Shown only for a VERIFIED
 * contract whose refund script is that address; the wallet starts only then and lives in memory.
 */
export function ReceiptRefundWalletCard({
  paymentId,
  verified,
  operator,
  privateKey,
}: {
  paymentId: string;
  verified: VerifiedPayment;
  operator: OperatorInfo;
  privateKey: string;
}) {
  if (!refundsToBuyerKey(verified.params, operator)) return null;
  return <OwnRefundWallet paymentId={paymentId} privateKey={privateKey} />;
}

function OwnRefundWallet({ paymentId, privateKey }: { paymentId: string; privateKey: string }) {
  return <RefundWalletBody paymentId={paymentId} wallet={useRefundWallet(privateKey)} />;
}

/** The card over an already started wallet: the pay page shares the one Lightning uses. */
export function RefundWalletBody({
  paymentId,
  wallet,
  completePayment,
}: {
  /** The payment whose receipt key this wallet is: its Lightning sends are stored under it. */
  paymentId: string;
  wallet: ReturnType<typeof useRefundWallet>;
  /** A Lightning payment waits in this wallet: forward it to the contract. */
  completePayment?: { amount: number; onComplete(): void; pending: boolean };
}) {
  const [destination, setDestination] = useState("");
  const [amount, setAmount] = useState("");
  const [confirming, setConfirming] = useState(false);

  const balance = wallet.balance.data?.available ?? 0;
  const parsed = destination.trim() ? parseDestination(destination) : null;
  const sats = parsed?.amount ?? (amount.trim() ? Number(amount) : balance);
  const valid = !!parsed && Number.isSafeInteger(sats) && sats > 0 && sats <= balance;
  const expiring = wallet.expiring.data;

  async function confirmSend() {
    try {
      await wallet.send({ destination: destination.trim(), amount: sats });
      setDestination("");
      setAmount("");
    } catch {
      // Shown below from the mutation state.
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Wallet className="size-4" />
          Refund wallet
        </CardTitle>
        <CardDescription>
          Refunds of this payment arrive at the wallet of your receipt code. You can send them to
          your own wallet from here.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {completePayment && balance >= completePayment.amount && (
          <Alert>
            <AlertTitle>
              This wallet holds your Lightning payment ({formatPrice(balance)})
            </AlertTitle>
            <AlertDescription className="space-y-3">
              <p>
                Complete the payment to send it to the merchant&apos;s contract, or send it to your
                own wallet below.
              </p>
              <Button
                size="sm"
                disabled={completePayment.pending}
                onClick={completePayment.onComplete}
              >
                {completePayment.pending && <Loader2 className="animate-spin" />}
                Complete payment
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {wallet.failed ? (
          <Alert action="negative">
            <AlertTitle>The refund wallet could not be opened</AlertTitle>
            <AlertDescription>
              The Arkade operator could not be reached from this browser. Reload to try again.
            </AlertDescription>
          </Alert>
        ) : !wallet.ready || wallet.balance.isPending ? (
          <Skeleton className="h-10 w-48" />
        ) : wallet.balance.isError ? (
          <p className="text-sm text-destructive">Unable to load the balance.</p>
        ) : balance === 0 ? (
          <p className="text-sm text-muted-foreground">
            {wallet.sendState.isSuccess
              ? "Sent. Nothing is left in this wallet (0 sats)."
              : "Balance: 0 sats. Refunds of this payment will show up here."}
          </p>
        ) : (
          <>
            <p className="text-3xl font-bold tabular-nums">{formatPrice(balance)}</p>

            {expiring && expiring.count > 0 && (
              <Alert action="negative">
                <TimerReset />
                <AlertTitle>
                  {formatPrice(expiring.value)} in {expiring.count}{" "}
                  {expiring.count === 1 ? "coin" : "coins"} close to expiry
                </AlertTitle>
                <AlertDescription className="space-y-3">
                  <p>
                    {expiring.earliest
                      ? `The first expires ${expiring.earliest.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}. `
                      : ""}
                    Renew them now, or send them to your own wallet, before the Arkade operator
                    sweeps them.
                  </p>
                  <Button
                    size="sm"
                    action="warning"
                    variant="outline"
                    disabled={wallet.renewState.isPending}
                    onClick={() => wallet.renew().catch(() => {})}
                  >
                    {wallet.renewState.isPending ? (
                      <Loader2 className="animate-spin" />
                    ) : (
                      <RefreshCw />
                    )}
                    {wallet.renewState.isPending ? "Waiting for the next batch…" : "Renew"}
                  </Button>
                  {wallet.renewState.isError && (
                    <p className="text-sm text-destructive">
                      {errorMessage(wallet.renewState.error, "Could not renew the coins")}
                    </p>
                  )}
                </AlertDescription>
              </Alert>
            )}

            <Field>
              <FieldLabel htmlFor="refund-destination">Send to my wallet</FieldLabel>
              <Input
                id="refund-destination"
                placeholder="tark1… or tb1… or a BIP21 URI"
                value={destination}
                onChange={(e) => setDestination(e.target.value)}
                aria-invalid={!parsed && !!destination.trim()}
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-xs"
              />
              {!parsed && destination.trim() && (
                <FieldDescription className="text-destructive">
                  Address not recognized.
                </FieldDescription>
              )}
            </Field>
            {parsed && !parsed.amount && (
              <Field>
                <FieldLabel htmlFor="refund-amount">Amount (sats)</FieldLabel>
                <Input
                  id="refund-amount"
                  type="number"
                  min={1}
                  max={balance}
                  placeholder={String(balance)}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
                <FieldDescription>Leave empty to send everything.</FieldDescription>
              </Field>
            )}
            {parsed && sats > balance && (
              <p className="text-sm text-destructive">
                That is more than the {formatPrice(balance)} available.
              </p>
            )}
            {wallet.sendState.isError && (
              <p className="text-sm text-destructive">
                {errorMessage(wallet.sendState.error, "The transfer failed")}
              </p>
            )}
            {wallet.sendState.isSuccess && <p className="text-sm text-muted-foreground">Sent.</p>}
            <Button
              disabled={!valid || wallet.sendState.isPending}
              onClick={() => setConfirming(true)}
            >
              {wallet.sendState.isPending && <Loader2 className="animate-spin" />}
              Send to my wallet
            </Button>

            <AlertDialog open={confirming} onOpenChange={setConfirming}>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Send {formatPrice(valid ? sats : 0)}?</AlertDialogTitle>
                  <AlertDialogDescription asChild>
                    <div className="space-y-2">
                      <p>This cannot be undone. It goes to:</p>
                      <p className="font-mono text-xs break-all">{destination.trim()}</p>
                      {parsed && !parsed.arkAddress && (
                        <p>
                          This leaves Arkade through a collaborative exit, settled in the next
                          batch.
                        </p>
                      )}
                    </div>
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction onClick={() => void confirmSend()}>Send</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </>
        )}
        {wallet.ready && wallet.balance.isSuccess && (
          <LightningSend paymentId={paymentId} wallet={wallet} />
        )}
      </CardContent>
    </Card>
  );
}
