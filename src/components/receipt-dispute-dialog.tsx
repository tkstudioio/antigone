"use client";

import { useState } from "react";
import type { VirtualCoin } from "@arkade-os/sdk";
import { Controller } from "react-hook-form";
import { Scale, TriangleAlert } from "lucide-react";

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Textarea,
} from "@tkstudio/design-system";
import {
  DisputeReasonNotSentError,
  useDisputeForm,
  useOpenDispute,
  type DisputeFormValues,
} from "@/hooks/checkout";
import { buildSpend } from "@/lib/contract/spend";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { formatPrice } from "@/lib/utils";

/**
 * "Report a problem" from the receipt: the buyer's browser moves the whole coin into the
 * arbiter's contract (signed with the receipt key) and sends the reason to the gateway. Offered
 * only for a verified contract, a funded coin this browser found in it and before `claimAt` (the
 * caller checks all three).
 */
export function ReceiptDisputeDialog({
  paymentId,
  verified,
  coin,
  outpoint,
  privateKey,
  merchant,
  timeLeft,
  reasonStored,
  onHoldTxid = null,
}: {
  /**
   * The payment is already on hold (this browser found its coin in the disputed contract) but the
   * gateway has no message: the transaction that put it there. Only the message is sent.
   */
  onHoldTxid?: string | null;
  /** The gateway already holds a reason for this payment (another of its coins was reported). */
  reasonStored: boolean;
  merchant: string;
  /** Time left to report, shown in the button ("143h 05m"). */
  timeLeft: string | null;
  paymentId: string;
  verified: VerifiedPayment;
  coin: VirtualCoin;
  outpoint: string;
  privateKey: string;
}) {
  const [open, setOpen] = useState(false);
  const form = useDisputeForm();
  const dispute = useOpenDispute(paymentId);
  // The dispute is on the operator but the reason was not sent: only the reason is retried.
  const unsent = dispute.error instanceof DisputeReasonNotSentError ? dispute.error : null;
  const heldTxid = unsent?.txid ?? onHoldTxid;

  async function onSubmit({ reason }: DisputeFormValues) {
    const ok = await dispute
      .mutateAsync({
        verified,
        outpoint,
        privateKey,
        reason,
        txid: heldTxid ?? undefined,
        reasonStored,
      })
      .then(() => true)
      .catch(() => false);
    if (ok) {
      setOpen(false);
      form.reset();
      dispute.reset();
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button action="muted" variant="link">
          <Scale /> {onHoldTxid ? "Tell the reviewer what happened" : "Report a problem"}
          {timeLeft && <span className="font-mono text-xs tabular-nums">{timeLeft}</span>}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Report a problem</DialogTitle>
            <DialogDescription>
              Tell an independent reviewer what went wrong with your order.
            </DialogDescription>
          </DialogHeader>
          {!heldTxid && (
            <>
              <Alert action="negative" icon={<TriangleAlert />}>
                <AlertTitle>This cannot be undone</AlertTitle>
                <AlertDescription>
                  The whole payment ({formatPrice(coin.value)}) is put on hold: neither you nor{" "}
                  {merchant} can touch it until the reviewer decides. If nobody decides in time, it
                  comes back to you minus the service fee.
                </AlertDescription>
              </Alert>
              <DisputeOutputs verified={verified} coin={coin} />
            </>
          )}
          {unsent && (
            <Alert action="negative">
              <AlertTitle>Your report is in</AlertTitle>
              <AlertDescription>
                <p>
                  The payment is already on hold, but your message did not reach us:{" "}
                  {unsent.message.replace(/^[^:]*: /, "")}. Send it again; do not report twice.
                </p>
                <p className="font-mono text-xs break-all">Reference {unsent.txid}</p>
              </AlertDescription>
            </Alert>
          )}
          <Controller
            control={form.control}
            name="reason"
            render={({ field, fieldState }) => (
              <Field invalid={fieldState.invalid}>
                <FieldLabel>What went wrong?</FieldLabel>
                <Textarea
                  {...field}
                  rows={5}
                  maxLength={2000}
                  placeholder="What did you order, and what happened?"
                />
                <FieldDescription>Up to 2,000 characters. The reviewer reads it.</FieldDescription>
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
          <DialogFooter>
            <Button type="submit" action="negative" loading={dispute.isPending}>
              {unsent
                ? "Send the message again"
                : onHoldTxid
                  ? "Send the message"
                  : "Report the problem"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The one output of the dispute this browser will sign: the whole coin to the disputed contract. */
function DisputeOutputs({ verified, coin }: { verified: VerifiedPayment; coin: VirtualCoin }) {
  let outputs: { script: string; amount: number }[] | null = null;
  try {
    outputs = buildSpend("dispute", {
      params: verified.params,
      vtxo: coin,
      disputeScript: verified.derived.disputeScript,
    }).outputs;
  } catch {
    // Not funded: shown below, nothing is signed.
  }
  if (!outputs) {
    return (
      <p className="text-sm text-negative-text">
        This payment cannot be put on hold right now: nothing was changed.
      </p>
    );
  }
  return (
    <dl className="space-y-1 text-sm">
      {outputs.map((out, i) => (
        <div key={i} className="flex justify-between gap-4">
          <dt className="text-muted-foreground">Put on hold for review</dt>
          <dd className="font-medium">{formatPrice(out.amount)}</dd>
        </div>
      ))}
    </dl>
  );
}
