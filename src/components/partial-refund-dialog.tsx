"use client";

import { useState } from "react";
import {
  Button,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@tkstudio/design-system";
import { Controller, useWatch } from "react-hook-form";

import { DetailList, DetailRow } from "@/components/common/detail-row";
import { partialRefundSplit, useOfferPartialRefund, usePartialRefundForm } from "@/hooks/payments";
import { buildSpend } from "@/lib/contract/spend";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { formatPrice } from "@/lib/utils";

/** The exact outputs the signed spend will pay, in mono and tabular figures. */
function Outputs({ payouts }: { payouts: { label: string; amount: number }[] }) {
  return (
    <div className="rounded-md border border-border bg-muted p-3">
      <DetailList className="divide-transparent">
        {payouts.map((p) => (
          <DetailRow key={p.label} label={p.label}>
            <span className="font-mono tabular-nums">{formatPrice(p.amount)}</span>
          </DetailRow>
        ))}
      </DetailList>
    </div>
  );
}

/**
 * The body of a partial refund, to sit inside a dialog (the refund dialog's "Part of it" choice):
 * the amount form with the live split, then a confirm state in the same dialog. You choose how
 * much goes back to the customer, you get the rest after the service fee. Nothing moves until the
 * CUSTOMER also accepts it from their receipt (both signatures are needed), so this is an offer.
 *
 * The split is previewed from the funds as last seen; when you confirm, this browser reads them
 * again and refuses if the outputs changed since you reviewed them.
 */
export function PartialRefundFlow({
  paymentId,
  verified,
  outpoint,
  lastSeenValue,
  disputed,
  onCancel,
  onSent,
}: {
  paymentId: string;
  verified: VerifiedPayment | null;
  outpoint: string;
  /** The funds' value as the gateway last saw it. */
  lastSeenValue: number | null;
  /** The funds are under review: the offer settles it without the independent reviewer. */
  disputed: boolean;
  onCancel: () => void;
  onSent: () => void;
}) {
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
  // spend will be: the confirm state shows exactly these outputs.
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
            ? "To you"
            : out.script === verified.params.buyerRefundScript
              ? "Back to the customer"
              : "Service fee",
        amount: out.amount,
      }));
    } catch {
      split = null;
    }
  }

  if (confirm) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Offer {formatPrice(split?.buyer ?? 0)} back?</DialogTitle>
          <DialogDescription>
            The customer can accept it from their receipt until the payment moves on. It cannot be
            withdrawn, only replaced by a new offer, so make sure you agreed on it.
          </DialogDescription>
        </DialogHeader>
        <Outputs payouts={payouts} />
        <DialogFooter className="flex-col-reverse sm:flex-row">
          <Button
            type="button"
            variant="outline"
            action="muted"
            disabled={offer.isPending}
            onClick={() => setConfirm(false)}
          >
            Back
          </Button>
          <Button
            loading={offer.isPending}
            disabled={!verified || split === null}
            onClick={() =>
              verified &&
              split &&
              offer.mutate(
                { verified, outpoint, buyerAmount: split.buyer, expected: outputs },
                { onSuccess: onSent }
              )
            }
          >
            Offer refund
          </Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Refund part of it</DialogTitle>
        <DialogDescription>
          {disputed
            ? "Settle the review with the customer without the independent reviewer. "
            : "Agree an amount with the customer. "}
          They accept it from their receipt; until then nothing moves.
        </DialogDescription>
      </DialogHeader>
      <form
        id="partial-refund"
        noValidate
        onSubmit={form.handleSubmit(() => setConfirm(true))}
        className="flex flex-col gap-4"
      >
        <Controller
          control={form.control}
          name="buyerAmount"
          render={({ field, fieldState }) => (
            <Field invalid={fieldState.invalid}>
              <FieldLabel>Back to the customer</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  {...field}
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="e.g. 20000"
                  className="tabular-nums"
                  autoFocus
                />
                <InputGroupAddon>sats</InputGroupAddon>
              </InputGroup>
              <FieldDescription>
                You keep the rest
                {lastSeenValue === null ? "" : ` of ${formatPrice(lastSeenValue)}`}, minus the
                service fee of {formatPrice(terms.fee)}.
              </FieldDescription>
              {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
            </Field>
          )}
        />
        {payouts.length > 0 ? (
          <Outputs payouts={payouts} />
        ) : (
          <p className="rounded-md border border-dashed border-border p-3 text-sm text-muted-foreground">
            Enter an amount to see the split.
          </p>
        )}
      </form>
      <DialogFooter className="flex-col-reverse sm:flex-row">
        <Button type="button" variant="outline" action="muted" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" form="partial-refund" disabled={split === null}>
          Review offer
        </Button>
      </DialogFooter>
    </>
  );
}
