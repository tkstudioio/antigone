"use client";

import { useState } from "react";
import { Controller, useWatch } from "react-hook-form";
import { Loader2, Scale } from "lucide-react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { partialRefundSplit, useOfferPartialRefund, usePartialRefundForm } from "@/hooks/payments";
import { buildSpend } from "@/lib/contract/spend";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { formatPrice } from "@/lib/utils";

/**
 * Offer the buyer a partial refund: you choose how much goes back to them, you get the rest after
 * the gateway fee. Nothing moves until the BUYER also signs (from their receipt): the contract
 * needs both signatures, so you cannot do this alone. Disabled without a verified contract.
 *
 * The split is previewed from the coin as last seen; when you sign, this browser reads the coin
 * from the Arkade operator again and refuses if the outputs changed since you reviewed them.
 */
export function PartialRefundDialog({
  paymentId,
  verified,
  outpoint,
  lastSeenValue,
  disputed,
}: {
  paymentId: string;
  verified: VerifiedPayment | null;
  outpoint: string;
  /** The coin's value as the gateway last saw it. */
  lastSeenValue: number | null;
  /** The coin is in the dispute contract: the offer settles the dispute without the arbiter. */
  disputed: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const offer = useOfferPartialRefund(paymentId);
  const terms = {
    value: lastSeenValue ?? 0,
    fee: verified?.params.fee ?? 0,
    amount: verified?.params.amount ?? 0,
  };
  const form = usePartialRefundForm(terms);
  const text = useWatch({ control: form.control, name: "buyerAmount" });

  // The legs the form's value gives (null while it is empty or refused), built the way the signed
  // spend will be: the confirmation shows exactly these outputs.
  let split: ReturnType<typeof partialRefundSplit> | null = null;
  let payouts: { label: string; amount: number }[] = [];
  let outputs: { script: string; amount: number }[] = [];
  if (verified && lastSeenValue !== null && /^\d+$/.test(text.trim())) {
    try {
      split = partialRefundSplit(terms, Number(text));
      outputs = buildSpend("partialRefund", {
        params: verified.params,
        vtxo: { txid: "00".repeat(32), vout: 0, value: lastSeenValue },
        at: disputed ? "disputed" : "open",
        split: { merchantShare: split.merchant },
      }).outputs;
      payouts = outputs.map((out) => ({
        label:
          out.script === verified.params.merchantScript
            ? "To you (your payout address)"
            : out.script === verified.params.buyerRefundScript
              ? "Back to the buyer"
              : "Gateway fee",
        amount: out.amount,
      }));
    } catch {
      split = null;
    }
  }

  function onOpenChange(next: boolean) {
    if (offer.isPending) return;
    setOpen(next);
    if (!next) {
      setConfirm(false);
      form.reset();
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogTrigger asChild>
          <Button
            size="sm"
            variant="outline"
            action="muted"
            disabled={!verified || lastSeenValue === null}
            title="Refund part of the payment by agreement with the buyer: both of you sign."
          >
            <Scale />
            Partial refund
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Offer a partial refund</DialogTitle>
            <DialogDescription>
              {disputed
                ? "Settle this dispute with the buyer without the arbiter. "
                : "Refund part of this payment by agreement with the buyer. "}
              The buyer has to accept it from their receipt: the contract needs their signature too,
              and until then nothing moves.
            </DialogDescription>
          </DialogHeader>
          <form
            id="partial-refund"
            onSubmit={form.handleSubmit(() => {
              setOpen(false);
              setConfirm(true);
            })}
          >
            <Controller
              control={form.control}
              name="buyerAmount"
              render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid}>
                  <FieldLabel htmlFor="partial-refund-amount">
                    Refund to the buyer (sats)
                  </FieldLabel>
                  <Input
                    {...field}
                    id="partial-refund-amount"
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="e.g. 20000"
                    aria-invalid={fieldState.invalid}
                  />
                  <FieldDescription>
                    You get the rest of the coin
                    {lastSeenValue === null ? "" : ` (${formatPrice(lastSeenValue)})`} minus the
                    gateway fee of {formatPrice(terms.fee)}.
                  </FieldDescription>
                  {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                </Field>
              )}
            />
          </form>
          <dl className="space-y-1 text-sm">
            {payouts.length > 0 ? (
              payouts.map((p) => (
                <div key={p.label} className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">{p.label}</dt>
                  <dd className="font-medium">{formatPrice(p.amount)}</dd>
                </div>
              ))
            ) : (
              <p className="text-muted-foreground">Enter an amount to see the split.</p>
            )}
          </dl>
          <DialogFooter>
            <Button type="submit" form="partial-refund" disabled={split === null}>
              Review
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirm} onOpenChange={(next) => !offer.isPending && setConfirm(next)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Sign this partial refund offer?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>
                  Your browser signs these outputs. The buyer can accept the offer at any time until
                  the coin moves (a renewal or a release), so make sure you agreed on it. It cannot
                  be withdrawn once signed, only replaced by a new offer.
                </p>
                <dl className="space-y-1">
                  {payouts.map((p) => (
                    <div key={p.label} className="flex justify-between gap-4">
                      <dt>{p.label}</dt>
                      <dd className="font-medium">{formatPrice(p.amount)}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={offer.isPending}>Cancel</AlertDialogCancel>
            <Button
              disabled={!verified || split === null || offer.isPending}
              onClick={() =>
                verified &&
                split &&
                offer.mutate(
                  { verified, outpoint, buyerAmount: split.buyer, expected: outputs },
                  {
                    onSuccess: () => {
                      setConfirm(false);
                      form.reset();
                    },
                  }
                )
              }
            >
              {offer.isPending && <Loader2 className="animate-spin" />}
              Sign and offer
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
