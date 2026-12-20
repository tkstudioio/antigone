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
import { PaymentItemsList } from "@/components/payment-items-list";
import { buildSpend } from "@/lib/contract/spend";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { itemsTotal, lineTotal, type ItemRefund, type PaymentItem } from "@/lib/payment-items";
import { formatPrice } from "@/lib/utils";

/** What the merchant typed next to each line: sats to give back of it (absent = none). */
type Picks = Record<number, string>;

/** The typed sats of one line: a whole number from 1 to the line's total, else null. */
function pickedAmount(item: PaymentItem, text: string | undefined): number | null {
  const value = (text ?? "").trim();
  if (!/^\d+$/.test(value)) return null;
  const amount = Number(value);
  return amount > 0 && amount <= lineTotal(item) ? amount : null;
}

/** The breakdown the picks give, and whether every non-empty pick is valid. */
function readPicks(items: readonly PaymentItem[], picks: Picks) {
  const refunds: ItemRefund[] = [];
  let valid = true;
  items.forEach((item, index) => {
    const text = picks[index]?.trim();
    if (!text) return;
    const amount = pickedAmount(item, text);
    if (amount === null) valid = false;
    else refunds.push({ index, amount });
  });
  return { refunds, valid, total: refunds.reduce((sum, r) => sum + r.amount, 0) };
}

/**
 * The item picker of a partial refund: next to each line, the sats to give back of it. "All" fills
 * the line's total; a smaller number refunds the line in part; empty leaves it alone.
 */
function ItemPicker({
  items,
  picks,
  onPick,
}: {
  items: readonly PaymentItem[];
  picks: Picks;
  onPick: (index: number, text: string) => void;
}) {
  return (
    <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
      {items.map((item, index) => {
        const text = picks[index] ?? "";
        const total = lineTotal(item);
        const invalid = text.trim() !== "" && pickedAmount(item, text) === null;
        const whole = pickedAmount(item, text) === total;
        return (
          <li key={index} className="flex flex-col gap-1 p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="break-words text-sm text-foreground">{item.name}</p>
                <p className="text-xs text-muted-foreground tabular-nums">
                  {item.quantity > 1 ? `${item.quantity} × ${formatPrice(item.unitPrice)} · ` : ""}
                  {formatPrice(total)}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={whole ? "solid" : "outline"}
                  action="muted"
                  aria-pressed={whole}
                  onClick={() => onPick(index, whole ? "" : String(total))}
                >
                  All
                </Button>
                <InputGroup className="w-32">
                  <InputGroupInput
                    value={text}
                    onChange={(event) => onPick(index, event.target.value)}
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="0"
                    aria-label={`Sats to refund of ${item.name}`}
                    aria-invalid={invalid}
                    className="tabular-nums"
                  />
                  <InputGroupAddon>sats</InputGroupAddon>
                </InputGroup>
              </div>
            </div>
            {invalid && (
              <p className="text-right text-xs text-negative-text">
                Enter 1 to {formatPrice(total)}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}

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
  items = [],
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
  /** The payment's line items: the refund is then chosen item by item (or as a plain amount). */
  items?: readonly PaymentItem[];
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
  // With items the refund is picked line by line and the amount is their sum; "a plain amount"
  // falls back to the single field (a goodwill refund that is no item's).
  const [byItem, setByItem] = useState(items.length > 0);
  const [picks, setPicks] = useState<Picks>({});
  const picked = readPicks(items, picks);

  function onPick(index: number, value: string) {
    const next = { ...picks, [index]: value };
    setPicks(next);
    const { total } = readPicks(items, next);
    form.setValue("buyerAmount", total > 0 ? String(total) : "", { shouldValidate: total > 0 });
  }

  function switchMode(next: boolean) {
    setByItem(next);
    setPicks({});
    form.reset({ buyerAmount: "" });
  }

  const itemRefunds = byItem && picked.valid && picked.refunds.length > 0 ? picked.refunds : [];
  const everyItem = byItem && picked.total > 0 && picked.total >= itemsTotal(items);
  const amountError = form.formState.errors.buyerAmount?.message;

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
        {itemRefunds.length > 0 && (
          <PaymentItemsList
            items={items.filter((_, index) => itemRefunds.some((r) => r.index === index))}
            refunds={itemRefunds.map((r, position) => ({ index: position, amount: r.amount }))}
            refundLabel="back"
            className="rounded-md border border-border px-3"
          />
        )}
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
                {
                  verified,
                  outpoint,
                  buyerAmount: split.buyer,
                  expected: outputs,
                  items: itemRefunds,
                },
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
            : byItem
              ? "Choose what goes back: a whole item, or part of its price. "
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
        {byItem ? (
          <>
            <ItemPicker items={items} picks={picks} onPick={onPick} />
            {everyItem ? (
              <p className="text-sm text-negative-text">
                To refund every item, choose Everything: it sends the whole payment back, with no
                fee.
              </p>
            ) : (
              amountError &&
              picked.total > 0 && <p className="text-sm text-negative-text">{amountError}</p>
            )}
            <p className="text-sm text-muted-foreground">
              You keep the rest
              {lastSeenValue === null ? "" : ` of ${formatPrice(lastSeenValue)}`}, minus the service
              fee of {formatPrice(terms.fee)}.
            </p>
          </>
        ) : (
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
        )}
        {items.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            action="muted"
            size="sm"
            className="-ml-3 self-start"
            onClick={() => switchMode(!byItem)}
          >
            {byItem ? "Enter a plain amount instead" : "Choose items instead"}
          </Button>
        )}
        {payouts.length > 0 ? (
          <Outputs payouts={payouts} />
        ) : (
          <p className="rounded-md border border-dashed border-border p-3 text-sm text-muted-foreground">
            {byItem
              ? "Choose what to refund to see the split."
              : "Enter an amount to see the split."}
          </p>
        )}
      </form>
      <DialogFooter className="flex-col-reverse sm:flex-row">
        <Button type="button" variant="outline" action="muted" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="submit"
          form="partial-refund"
          disabled={split === null || (byItem && !picked.valid)}
        >
          Review offer
        </Button>
      </DialogFooter>
    </>
  );
}
