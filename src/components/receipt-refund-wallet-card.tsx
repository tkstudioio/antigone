"use client";

import { useState } from "react";
import { RefreshCw, TimerReset, Wallet, Zap } from "lucide-react";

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
import { LightningSend } from "@/components/lightning-send";
import { useRefundWallet } from "@/hooks/refund-wallet";
import type { OperatorInfo } from "@/lib/ark/operator";
import { parseDestination } from "@/lib/ark/payment-uri";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { LIGHTNING_ENABLED, sendStoreId } from "@/lib/lightning/config";
import { hasLightningRecords } from "@/lib/lightning/store";
import { refundsToBuyerKey } from "@/lib/refund-wallet";
import { formatPrice } from "@/lib/utils";

const errorMessage = (err: unknown, fallback: string) =>
  err instanceof Error && err.message ? err.message : fallback;

/** Statuses in which a refund is expected here even while the balance is still 0. */
const REFUND_EXPECTED = new Set(["refunded", "resolved", "disputed"]);

/**
 * The buyer's refund wallet: refunds of this payment arrive at the default Arkade address of the
 * receipt key, so the receipt code is also the key to that money. Shown only for a VERIFIED
 * contract; the wallet starts only then and lives in memory. When the buyer entered a refund address of
 * their own, no refund comes here: only money of a Lightning payment that was not sent on.
 * It stays out of the way (renders nothing) until it holds money, or the payment is refunded,
 * resolved or under review, or this browser sent some of it over Lightning.
 */
export function ReceiptRefundWalletCard({
  paymentId,
  verified,
  operator,
  privateKey,
  status,
}: {
  paymentId: string;
  verified: VerifiedPayment;
  operator: OperatorInfo;
  privateKey: string;
  status: string;
}) {
  const refundsHere = refundsToBuyerKey(verified.params, operator);
  return (
    <OwnRefundWallet
      paymentId={paymentId}
      privateKey={privateKey}
      expected={refundsHere && REFUND_EXPECTED.has(status)}
      held={!refundsHere}
    />
  );
}

function OwnRefundWallet({
  paymentId,
  privateKey,
  expected,
  held,
}: {
  paymentId: string;
  privateKey: string;
  expected: boolean;
  held: boolean;
}) {
  return (
    <RefundWalletBody
      paymentId={paymentId}
      wallet={useRefundWallet(privateKey, paymentId)}
      expected={expected}
      held={held}
    />
  );
}

/** The card over an already started wallet: the pay page shares the one Lightning uses. */
export function RefundWalletBody({
  paymentId,
  wallet,
  expected,
  completePayment,
  held = false,
}: {
  /** The payment whose receipt key this wallet is: its Lightning sends are stored under it. */
  paymentId: string;
  wallet: ReturnType<typeof useRefundWallet>;
  /** Money is on its way here: show the card even while the balance is still 0. */
  expected: boolean;
  /** A Lightning payment waits in this wallet: send it on to pay the merchant. */
  completePayment?: { amount: number; onComplete(): void; pending: boolean };
  /** A Lightning payment that is not sent on to the merchant: it is the buyer's to take back. */
  held?: boolean;
}) {
  const [destination, setDestination] = useState("");
  const [amount, setAmount] = useState("");
  const [confirming, setConfirming] = useState(false);

  const balance = wallet.balance.data?.available ?? 0;
  const parsed = destination.trim() ? parseDestination(destination) : null;
  const sats = parsed?.amount ?? (amount.trim() ? Number(amount) : balance);
  const valid = !!parsed && Number.isSafeInteger(sats) && sats > 0 && sats <= balance;
  const expiring = wallet.expiring.data;

  // A Lightning send that does not complete comes back only while `LightningSend` is mounted, so its
  // stored records keep the card on screen even at a balance of 0.
  const hasSends = LIGHTNING_ENABLED && hasLightningRecords(sendStoreId(paymentId));
  // Nothing to show until there is money, a refund is expected, or something went out.
  const wanted = expected || hasSends;
  const hidden = wallet.failed
    ? !wanted
    : !wallet.sendState.isSuccess &&
      !(wallet.ready && wallet.balance.isSuccess && (balance > 0 || wanted));

  async function confirmSend() {
    try {
      await wallet.send({ destination: destination.trim(), amount: sats });
      setDestination("");
      setAmount("");
    } catch {
      // Shown below from the mutation state.
    }
  }

  if (hidden) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Wallet className="size-4" />
          {completePayment || held ? "Your payment wallet" : "Your refund"}
        </CardTitle>
        <CardDescription>
          {completePayment
            ? "Your Lightning payment arrived here, but the merchant has not received it yet."
            : held
              ? "Money from a Lightning payment stays here and is not sent to the merchant. Send it to your own wallet."
              : "Refunds of this payment arrive here. Send them to your own wallet whenever you like."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {completePayment && balance >= completePayment.amount && (
          <Alert action="warning" icon={<Zap />}>
            <AlertTitle>Your Lightning payment is here ({formatPrice(balance)})</AlertTitle>
            <AlertDescription className="space-y-3">
              <p>
                Complete the payment to pay the merchant, or send the money to your own wallet
                below.
              </p>
              <Button
                size="sm"
                loading={completePayment.pending}
                onClick={completePayment.onComplete}
              >
                Complete payment
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {wallet.failed ? (
          <Alert action="negative">
            <AlertTitle>Your refund could not be loaded</AlertTitle>
            <AlertDescription className="space-y-2">
              <p>The network could not be reached from this browser.</p>
              <Button
                type="button"
                variant="outline"
                action="muted"
                size="sm"
                onClick={() => window.location.reload()}
              >
                Reload the page
              </Button>
            </AlertDescription>
          </Alert>
        ) : !wallet.ready || wallet.balance.isPending ? (
          <Skeleton className="h-10 w-48" />
        ) : wallet.balance.isError ? (
          <p className="text-sm text-negative-text">Unable to load the balance.</p>
        ) : balance === 0 ? (
          <p className="text-sm text-muted-foreground">
            {wallet.sendState.isSuccess
              ? "Sent. Nothing is left to collect."
              : hasSends
                ? "Nothing is left to collect right now."
                : held
                  ? "Nothing here yet. Money from your Lightning payment shows up here."
                  : "Nothing to collect yet. Your refund will show up here."}
          </p>
        ) : (
          <>
            <p className="text-3xl font-bold tabular-nums">{formatPrice(balance)}</p>

            {expiring && expiring.count > 0 && (
              <Alert action="negative" icon={<TimerReset />}>
                <AlertTitle>{formatPrice(expiring.value)} needs refreshing soon</AlertTitle>
                <AlertDescription className="space-y-3">
                  <p>
                    {expiring.earliest
                      ? `Part of it must be refreshed before ${expiring.earliest.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}. `
                      : ""}
                    Refresh it now, or send it to your own wallet.
                  </p>
                  <Button
                    size="sm"
                    action="warning"
                    variant="outline"
                    loading={wallet.renewState.isPending}
                    onClick={() => wallet.renew().catch(() => {})}
                  >
                    {!wallet.renewState.isPending && <RefreshCw />}
                    Refresh now
                  </Button>
                  {wallet.renewState.isError && (
                    <p className="text-sm text-negative-text">
                      {errorMessage(wallet.renewState.error, "Could not refresh it")}
                    </p>
                  )}
                </AlertDescription>
              </Alert>
            )}

            <Field invalid={!parsed && !!destination.trim()}>
              <FieldLabel>Send to my wallet</FieldLabel>
              <Input
                placeholder="Paste your wallet address or payment request"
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
                        <p>This address is outside Arkade: it can take a few minutes to arrive.</p>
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
        {wallet.ready && wallet.balance.isSuccess && (
          <LightningSend paymentId={paymentId} wallet={wallet} />
        )}
      </CardContent>
    </Card>
  );
}
