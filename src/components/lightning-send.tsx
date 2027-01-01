"use client";

import { useState } from "react";
import { Zap } from "lucide-react";
import { match } from "ts-pattern";

import { CopyRow } from "@/components/checkout-pay-step";
import { formatWhen } from "@/components/receipt-presentation";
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
  Field,
  FieldError,
  FieldLabel,
  Input,
  Separator,
  Spinner,
} from "@tkstudio/design-system";
import { useLightningSend, type LightningSendPlan } from "@/hooks/lightning";
import type { useRefundWallet } from "@/hooks/refund-wallet";
import { pinnedAttempt, readCheckoutKeys } from "@/lib/checkout-key";
import { maxInvoiceSats, sendStatus, type SendSwap } from "@/lib/lightning/send";
import { formatPrice } from "@/lib/utils";

const errorMessage = (err: unknown, fallback: string) =>
  err instanceof Error && err.message ? err.message : fallback;

/** Sends shown at once: the unfinished ones matter, an old paid one does not. */
const SHOWN_SENDS = 3;

/**
 * "Send to Lightning" on the refund wallet card: an invoice the buyer made for the amount this
 * page states, or a Lightning address this page asks for that amount. Everything happens in the
 * browser; nothing is sent to the gateway.
 */
export function LightningSend({
  paymentId,
  wallet,
}: {
  paymentId: string;
  wallet: ReturnType<typeof useRefundWallet>;
}) {
  const balance = wallet.balance.data?.available ?? 0;
  const lightning = useLightningSend({ paymentId, wallet: wallet.wallet, balance });
  const { review, send } = lightning;
  // The Lightning address the buyer gave before paying, if it could not receive refunds by itself.
  const [text, setText] = useState(
    () => pinnedAttempt(readCheckoutKeys(paymentId))?.refundLightning ?? ""
  );
  const [plan, setPlan] = useState<LightningSendPlan | null>(null);

  if (!lightning.enabled) return null;
  const most = maxInvoiceSats(balance);
  const sends = lightning.swaps.slice(0, SHOWN_SENDS);
  // With nothing to send and nothing sent there is nothing to say.
  if (balance === 0 && sends.length === 0 && !lightning.openError) return null;

  async function onReview() {
    send.reset();
    try {
      setPlan(await review.mutateAsync(text));
    } catch {
      // Shown below from the mutation state.
    }
  }

  async function onConfirm(confirmed: LightningSendPlan) {
    try {
      await send.mutateAsync(confirmed);
      setText("");
      review.reset();
    } catch {
      // Shown below from the mutation state.
    }
  }

  return (
    <div className="space-y-4">
      <Separator />
      <p className="flex items-center gap-2 text-sm font-medium">
        <Zap className="size-4" />
        Send to Lightning
      </p>

      {lightning.openError && (
        <Alert action="negative">
          <AlertTitle>Your Lightning sends could not be reopened</AlertTitle>
          <AlertDescription>
            {lightning.openError}. Reload this page: a send that did not complete comes back to this
            wallet only while this page is open.
          </AlertDescription>
        </Alert>
      )}

      {sends.map((swap) => (
        <SendLine key={swap.id} swap={swap} />
      ))}

      {balance > 0 && most === null && (
        <p className="text-sm text-muted-foreground">
          The balance is too small to send over Lightning: the smallest invoice is 330 sats, plus
          the fee.
        </p>
      )}
      {most !== null && (
        <>
          <p className="text-sm text-muted-foreground">
            To send everything, create an invoice in your Lightning wallet for exactly the amount
            below (the balance minus the Lightning fee) and paste it here. Or enter a Lightning
            address: this page asks it for an invoice of that amount.
          </p>
          <CopyRow label="Invoice amount to send everything (sats)" value={String(most)} />
          <Field invalid={review.isError}>
            <FieldLabel>Lightning invoice or address</FieldLabel>
            <Input
              placeholder="lntbs… or name@domain"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                if (review.isError) review.reset();
              }}
              autoComplete="off"
              spellCheck={false}
              mono
              className="text-xs"
            />
            {review.isError && (
              <FieldError>
                {errorMessage(review.error, "The Lightning payment could not be prepared")}
              </FieldError>
            )}
          </Field>
          {send.isError && (
            <p className="text-sm text-negative-text">
              {errorMessage(send.error, "The Lightning payment could not be started")}
            </p>
          )}
          <Button
            variant="outline"
            action="muted"
            disabled={!text.trim()}
            loading={review.isPending || send.isPending}
            onClick={() => void onReview()}
          >
            Review Lightning payment
          </Button>
        </>
      )}

      <AlertDialog open={plan !== null} onOpenChange={(open) => !open && setPlan(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Send {formatPrice(plan?.sats ?? 0)} over Lightning?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              {plan && (
                <div className="space-y-2">
                  <p>It goes to:</p>
                  <p className="font-mono text-xs break-all">
                    {plan.address ?? `${plan.bolt11.slice(0, 24)}…${plan.bolt11.slice(-12)}`}
                  </p>
                  <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 tabular-nums">
                    <dt>The recipient gets</dt>
                    <dd>{formatPrice(plan.sats)}</dd>
                    <dt>Lightning fee</dt>
                    <dd>{formatPrice(plan.feeSats)}</dd>
                    <dt>Leaves this wallet</dt>
                    <dd>{formatPrice(plan.giveSats)}</dd>
                    <dt>Stays in this wallet</dt>
                    <dd>{formatPrice(plan.leftover)}</dd>
                  </dl>
                  <p>
                    A payment that arrives cannot be undone. If it does not go through, the sats
                    come back to this wallet; that can take a few hours and needs this page open.
                  </p>
                </div>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel asChild>
              <Button variant="outline" action="muted">
                Cancel
              </Button>
            </AlertDialogCancel>
            <AlertDialogAction asChild>
              <Button onClick={() => plan && void onConfirm(plan)}>Send</Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function SendLine({ swap }: { swap: SendSwap }) {
  const back = swap.refundAtSec ? ` after ${formatWhen(swap.refundAtSec * 1000)}` : " later";
  if (swap.lost) {
    return (
      <Alert action="warning">
        <AlertTitle>
          A Lightning payment of {formatPrice(swap.sats)} can&apos;t be followed
        </AlertTitle>
        <AlertDescription>
          This page can&apos;t tell whether it was sent. Ask the recipient before you send again.
        </AlertDescription>
      </Alert>
    );
  }
  return match(sendStatus(swap.outcome))
    .with("sending", () => (
      <Alert action="muted" icon={<Spinner />}>
        <AlertTitle>Sending {formatPrice(swap.sats)} over Lightning…</AlertTitle>
        <AlertDescription>
          {formatPrice(swap.giveSats)} left this wallet. If the payment does not go through, they
          come back{back}: keep this page open, or reopen it in this browser then.
        </AlertDescription>
      </Alert>
    ))
    .with("paid", () => (
      <p className="text-sm text-muted-foreground">
        Sent {formatPrice(swap.sats)} over Lightning (fee {formatPrice(swap.feeSats)}).
      </p>
    ))
    .with("returning", () => (
      <Alert action="muted" icon={<Spinner />}>
        <AlertTitle>The Lightning payment did not go through</AlertTitle>
        <AlertDescription>
          {formatPrice(swap.giveSats)} are coming back to this wallet. Keep this page open.
        </AlertDescription>
      </Alert>
    ))
    .with("returned", () => (
      <p className="text-sm text-muted-foreground">
        A Lightning payment of {formatPrice(swap.sats)} did not go through:{" "}
        {formatPrice(swap.giveSats)} came back to this wallet.
      </p>
    ))
    .with("stuck", () => (
      <Alert action="negative">
        <AlertTitle>A Lightning payment of {formatPrice(swap.sats)} needs attention</AlertTitle>
        <AlertDescription>
          {swap.failure ?? "The payment did not complete"}. {formatPrice(swap.giveSats)} left this
          wallet; reopen this page in this browser{back} so they can come back.
        </AlertDescription>
      </Alert>
    ))
    .exhaustive();
}
