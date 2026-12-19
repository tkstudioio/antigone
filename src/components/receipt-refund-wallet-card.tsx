"use client";

import { useState } from "react";
import { RefreshCw, TimerReset, Wallet } from "lucide-react";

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
  AlertTitle,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  Skeleton,
} from "@tkstudio/design-system";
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
  verified,
  operator,
  privateKey,
}: {
  verified: VerifiedPayment;
  operator: OperatorInfo;
  privateKey: string;
}) {
  if (!refundsToBuyerKey(verified.params, operator)) return null;
  return <RefundWalletBody privateKey={privateKey} />;
}

function RefundWalletBody({ privateKey }: { privateKey: string }) {
  const wallet = useRefundWallet(privateKey);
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
          <p className="text-sm text-negative-text">Unable to load the balance.</p>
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
              <Alert action="negative" icon={<TimerReset />}>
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
                    loading={wallet.renewState.isPending}
                    onClick={() => wallet.renew().catch(() => {})}
                  >
                    {!wallet.renewState.isPending && <RefreshCw />}
                    {wallet.renewState.isPending ? "Waiting for the next batch…" : "Renew"}
                  </Button>
                  {wallet.renewState.isError && (
                    <p className="text-sm text-negative-text">
                      {errorMessage(wallet.renewState.error, "Could not renew the coins")}
                    </p>
                  )}
                </AlertDescription>
              </Alert>
            )}

            <Field invalid={!parsed && !!destination.trim()}>
              <FieldLabel>Send to my wallet</FieldLabel>
              <Input
                placeholder="tark1… or tb1… or a BIP21 URI"
                value={destination}
                onChange={(e) => setDestination(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                mono
                className="text-xs"
              />
              {!parsed && destination.trim() && <FieldError>Address not recognized.</FieldError>}
            </Field>
            {parsed && !parsed.amount && (
              <Field>
                <FieldLabel>Amount (sats)</FieldLabel>
                <Input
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
              <p className="text-sm text-negative-text">
                That is more than the {formatPrice(balance)} available.
              </p>
            )}
            {wallet.sendState.isError && (
              <p className="text-sm text-negative-text">
                {errorMessage(wallet.sendState.error, "The transfer failed")}
              </p>
            )}
            {wallet.sendState.isSuccess && <p className="text-sm text-muted-foreground">Sent.</p>}
            <Button
              disabled={!valid}
              loading={wallet.sendState.isPending}
              onClick={() => setConfirming(true)}
            >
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
                  <AlertDialogCancel asChild>
                    <Button variant="outline" action="muted">
                      Cancel
                    </Button>
                  </AlertDialogCancel>
                  <AlertDialogAction asChild>
                    <Button onClick={() => void confirmSend()}>Send</Button>
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </>
        )}
      </CardContent>
    </Card>
  );
}
