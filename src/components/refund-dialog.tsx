"use client";

import { useState } from "react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  SegmentedControl,
  SegmentedControlItem,
} from "@tkstudio/design-system";
import { CircleCheck, Undo2 } from "lucide-react";

import { DetailList, DetailRow } from "@/components/common/detail-row";
import { PartialRefundFlow } from "@/components/partial-refund-dialog";
import { useRefundCoin } from "@/hooks/payments";
import type { RatedAmount } from "@/lib/amount-unit";
import type { VerifiedPayment } from "@/lib/contract/verify";
import type { PaymentItem } from "@/lib/payment-items";
import { formatPrice } from "@/lib/utils";

type Mode = "full" | "partial";
type Step = "choose" | "sent-full" | "sent-offer";

/**
 * The one way to give money back: "Refund…" opens one dialog that offers the whole amount or part
 * of it (part needs the customer's agreement, so it is an offer). Disabled without a verified
 * payment. The spend is built in this browser from the verified parameters and the funds as the
 * network reports them when you confirm: the whole amount goes to the customer's refund address
 * and nowhere else, with no fee. Every outcome ends on a result screen inside the dialog.
 */
export function RefundDialog({
  paymentId,
  verified,
  outpoint,
  lastSeenValue,
  refundAddress,
  allowPartial = false,
  disputed = false,
  items = [],
  rated = null,
  label = "Refund…",
  extra,
  onOpenChange: onOpenChanged,
}: {
  paymentId: string;
  verified: VerifiedPayment | null;
  outpoint: string;
  /** The funds' value as this browser read it from the network; null until then: no refund. */
  lastSeenValue: number | null;
  refundAddress: string | null;
  /** Offer "Part of it" too (the payment's own funds, paid or under review). */
  allowPartial?: boolean;
  /** The funds are under review: a partial offer settles it. */
  disputed?: boolean;
  /** The payment's line items: "Part of it" then picks what to refund item by item. */
  items?: readonly PaymentItem[];
  /** A priced payment with a verified rate: "Part of it" is then typed in its currency. */
  rated?: RatedAmount | null;
  label?: string;
  /** These funds are an extra payment, not the payment's own. */
  extra?: boolean;
  /** A sent refund takes the funds away: the page keeps the dialog while it is open, for its result. */
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>("full");
  const [step, setStep] = useState<Step>("choose");
  const refund = useRefundCoin(paymentId);
  // Once confirmed, the amount reviewed: the network stops showing the funds as they move.
  const amount = refund.isPending || refund.isSuccess ? refund.variables.reviewed : lastSeenValue;

  function onOpenChange(next: boolean) {
    if (refund.isPending) return;
    setOpen(next);
    onOpenChanged?.(next);
    if (!next) {
      setMode("full");
      setStep("choose");
      refund.reset();
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          action="muted"
          disabled={!verified || (extra && lastSeenValue === null)}
        >
          <Undo2 />
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent>
        {step !== "choose" ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <CircleCheck className="size-5 text-positive-text" aria-hidden />
                {step === "sent-full" ? "Refund sent" : "Refund offered"}
              </DialogTitle>
              <DialogDescription>
                {step === "sent-full"
                  ? `${amount === null ? "The payment" : formatPrice(amount)} is on its way back to the customer. ${extra ? "Only the extra payment was refunded." : "The payment page shows it as refunded."}`
                  : "The customer can accept it from their receipt. The payment page shows the offer until they do, or until you replace it."}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </DialogFooter>
          </>
        ) : mode === "partial" && allowPartial ? (
          <>
            <SegmentedControl
              aria-label="How much to refund"
              value={mode}
              onValueChange={(v) => setMode(v as Mode)}
              className="w-full"
            >
              <SegmentedControlItem value="full" className="flex-1">
                Everything
              </SegmentedControlItem>
              <SegmentedControlItem value="partial" className="flex-1">
                {items.length > 0 ? "Some items" : "Part of it"}
              </SegmentedControlItem>
            </SegmentedControl>
            <PartialRefundFlow
              // What is typed is in one unit: a rate that changes under the open dialog starts it over.
              key={rated?.price.currency ?? "sats"}
              paymentId={paymentId}
              verified={verified}
              outpoint={outpoint}
              lastSeenValue={lastSeenValue}
              disputed={disputed}
              items={items}
              rated={rated}
              onCancel={() => onOpenChange(false)}
              onSent={() => setStep("sent-offer")}
            />
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Refund the customer</DialogTitle>
              <DialogDescription>
                Everything goes back to the customer&apos;s refund address, with no fee. This cannot
                be undone.
              </DialogDescription>
            </DialogHeader>
            {allowPartial && (
              <SegmentedControl
                aria-label="How much to refund"
                value={mode}
                onValueChange={(v) => setMode(v as Mode)}
                className="w-full"
              >
                <SegmentedControlItem value="full" className="flex-1">
                  Everything
                </SegmentedControlItem>
                <SegmentedControlItem value="partial" className="flex-1">
                  {items.length > 0 ? "Some items" : "Part of it"}
                </SegmentedControlItem>
              </SegmentedControl>
            )}
            <div className="rounded-md border border-border bg-muted p-3">
              <DetailList className="divide-transparent">
                <DetailRow label="Back to the customer">
                  <span className="font-mono tabular-nums">
                    {amount === null ? "—" : formatPrice(amount)}
                  </span>
                </DetailRow>
                <DetailRow label="Refund address" mono>
                  {refundAddress ?? "—"}
                </DetailRow>
              </DetailList>
            </div>
            <DialogFooter className="flex-col-reverse sm:flex-row">
              <Button
                type="button"
                variant="outline"
                action="muted"
                disabled={refund.isPending}
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button
                action="negative"
                loading={refund.isPending}
                disabled={!verified || lastSeenValue === null}
                onClick={() =>
                  verified &&
                  lastSeenValue !== null &&
                  refund.mutate(
                    { verified, outpoint, extra, reviewed: lastSeenValue },
                    { onSuccess: () => setStep("sent-full") }
                  )
                }
              >
                Refund {amount === null ? "everything" : formatPrice(amount)}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
