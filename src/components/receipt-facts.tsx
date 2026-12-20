"use client";

import { ChevronDown, ShieldCheck } from "lucide-react";

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@tkstudio/design-system";
import { CopyButton } from "@/components/common/copy-button";
import { DetailList, DetailRow } from "@/components/common/detail-row";
import { PaymentItemsList } from "@/components/payment-items-list";
import type { ItemRefund, PaymentItem } from "@/lib/payment-items";
import { formatPrice } from "@/lib/utils";

/**
 * The receipt's facts: merchant, what, amount, service fee, date, reference, payment id. The
 * values are the verified contract's. A quiet "Checked on this device" line closes it; its
 * collapsible says what exactly was checked (and, for a device that did not start the payment,
 * what is only as reported).
 */
export function ReceiptFacts({
  merchant,
  description,
  items = [],
  refundedItems = null,
  amount,
  fee,
  dateLabel,
  reference,
  paymentId,
  refundAddress,
  startedHere,
}: {
  merchant: string;
  description: string;
  /** The items bought, as the merchant listed them; empty when the payment is not itemised. */
  items?: readonly PaymentItem[];
  /** Which items were refunded (a breakdown that adds up to what came back), or null. */
  refundedItems?: readonly ItemRefund[] | null;
  amount: number;
  fee: number;
  dateLabel: string | null;
  reference: string | null;
  paymentId: string;
  refundAddress: string;
  /** This browser registered the payment (its own record of the refund address and time). */
  startedHere: boolean;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Receipt</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <DetailList>
          <DetailRow label="Merchant">{merchant}</DetailRow>
          <DetailRow label="For">{description}</DetailRow>
        </DetailList>
        <PaymentItemsList
          items={items}
          refunds={refundedItems}
          className="border-y border-border"
        />
        <DetailList>
          <DetailRow label="Amount">{formatPrice(amount)}</DetailRow>
          <DetailRow label="Service fee">{formatPrice(fee)} (included)</DetailRow>
          {dateLabel && <DetailRow label="Date">{dateLabel}</DetailRow>}
          {reference && <DetailRow label="Reference">{reference}</DetailRow>}
          <DetailRow label="Payment ID" mono>
            <span className="inline-flex max-w-full items-center gap-1">
              <span className="truncate">{paymentId}</span>
              <CopyButton value={paymentId} label="Copy payment ID" />
            </span>
          </DetailRow>
        </DetailList>

        <Collapsible className="border-t pt-3">
          <CollapsibleTrigger className="group flex w-full items-center justify-between gap-2 text-sm text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="size-4 text-positive-text" />
              Checked on this device
            </span>
            <ChevronDown className="size-4 transition-transform group-aria-expanded:rotate-180 motion-reduce:transition-none" />
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-2 pt-3 text-sm text-muted-foreground">
            <p>
              {startedHere
                ? "This device checked the payment terms, the amounts and the refund address against what it saved when you started to pay."
                : "This device checked the payment terms and amounts against your receipt code. It did not start this payment, so the protection date and the refund address below are as reported by Antigone Pay."}
            </p>
            <p className="break-all">
              Refunds can only go to <span className="font-mono text-xs">{refundAddress}</span>
            </p>
          </CollapsibleContent>
        </Collapsible>
      </CardContent>
    </Card>
  );
}
