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
 * Open a dispute from the receipt: the buyer's browser moves the whole coin into the arbiter's
 * contract (signed with the receipt key) and sends the reason to the gateway. Offered only for a
 * verified contract, a `paid` payment and before `claimAt` (the caller checks all three).
 */
export function ReceiptDisputeDialog({
  paymentId,
  verified,
  coin,
  outpoint,
  privateKey,
}: {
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

  async function onSubmit({ reason }: DisputeFormValues) {
    const ok = await dispute
      .mutateAsync({ verified, outpoint, privateKey, reason, txid: unsent?.txid })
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
        <Button action="negative" variant="outline">
          <Scale /> Open a dispute
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Open a dispute?</DialogTitle>
            <DialogDescription>
              Tell the arbiter what went wrong. Your browser signs the dispute with your receipt
              key.
            </DialogDescription>
          </DialogHeader>
          <Alert action="negative" icon={<TriangleAlert />}>
            <AlertTitle>This cannot be undone</AlertTitle>
            <AlertDescription>
              The whole payment ({formatPrice(coin.value)}) moves to a contract the arbiter
              controls. Neither you nor the merchant can release it any more: the arbiter decides
              how it is split, or, if nobody decides in time, it is refunded to you minus the
              gateway fee.
            </AlertDescription>
          </Alert>
          <DisputeOutputs verified={verified} coin={coin} />
          {unsent && (
            <Alert action="negative">
              <AlertTitle>Your dispute is open</AlertTitle>
              <AlertDescription>
                <p>
                  The payment is already in the disputed contract, but the gateway did not receive
                  your reason: {unsent.message.replace(/^[^:]*: /, "")}. Send the reason again; do
                  not open another dispute.
                </p>
                <p className="font-mono text-xs break-all">Transaction {unsent.txid}</p>
              </AlertDescription>
            </Alert>
          )}
          <Controller
            control={form.control}
            name="reason"
            render={({ field, fieldState }) => (
              <Field invalid={fieldState.invalid}>
                <FieldLabel>Reason</FieldLabel>
                <Textarea
                  {...field}
                  rows={5}
                  maxLength={2000}
                  placeholder="What did you order, and what happened?"
                />
                <FieldDescription>Up to 2,000 characters. The arbiter reads it.</FieldDescription>
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
          <DialogFooter>
            <Button type="submit" action="negative" loading={dispute.isPending}>
              {unsent ? "Send the reason again" : "Sign and open the dispute"}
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
        This coin cannot be disputed (it is not funded): nothing will be signed.
      </p>
    );
  }
  return (
    <dl className="space-y-1 text-sm">
      {outputs.map((out, i) => (
        <div key={i} className="flex justify-between gap-4">
          <dt className="text-muted-foreground">To the disputed contract (arbiter-controlled)</dt>
          <dd className="font-medium">{formatPrice(out.amount)}</dd>
        </div>
      ))}
    </dl>
  );
}
