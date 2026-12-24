"use client";

import { useEffect, useState } from "react";
import { Check, ChevronDown, RotateCcw, Scale, ShieldCheck } from "lucide-react";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Typography,
} from "@tkstudio/design-system";
import { CopyButton } from "@/components/common/copy-button";
import { Medallion, Ticket, TicketSection } from "@/components/common/ticket";
import { PaymentItemsList } from "@/components/payment-items-list";
import { RECEIPT_CODE_NOTE, ReceiptCode } from "@/components/receipt-code-card";
import type { ReceiptHeroText, ReceiptTone } from "@/components/receipt-presentation";
import type { ItemRefund, PaymentItem } from "@/lib/payment-items";
import { cn, formatPrice } from "@/lib/utils";

const TONE_CLASS: Record<ReceiptTone, string> = {
  positive: "bg-positive/10 text-positive-text",
  primary: "bg-primary/10 text-primary-text",
  warning: "bg-warning/10 text-warning-text",
  muted: "bg-muted text-muted-foreground",
};

const RING_CLASS: Record<ReceiptTone, string> = {
  positive: "bg-positive/25",
  primary: "bg-primary/25",
  warning: "bg-warning/25",
  muted: "bg-muted",
};

/**
 * The buyer's receipt as one paper till receipt: what happened, then the printed part (merchant,
 * lines, total, date and references), the receipt code and what this device checked. The values
 * are the verified contract's. `celebrate` plays the success moment once (CSS only, off under
 * `prefers-reduced-motion`); `notice` is the inline confirmation of what the buyer just did.
 */
export function ReceiptTicket({
  hero,
  status,
  celebrate,
  notice,
  merchant,
  description,
  items = [],
  refundedItems = null,
  amount,
  fee,
  refundedAmount,
  dateLabel,
  reference,
  paymentId,
  code,
  refundAddress,
  startedHere,
  children,
}: {
  hero: ReceiptHeroText;
  status: string;
  celebrate: boolean;
  notice: string | null;
  merchant: string;
  description: string;
  /** The items bought, as the merchant listed them; empty when the payment is not itemised. */
  items?: readonly PaymentItem[];
  /** Which items were refunded (a breakdown that adds up to what came back), or null. */
  refundedItems?: readonly ItemRefund[] | null;
  amount: number;
  fee: number;
  /** Sats that came back to the buyer, or null. */
  refundedAmount: number | null;
  /** When the payment was made, already formatted. */
  dateLabel: string | null;
  reference: string | null;
  paymentId: string;
  /** The receipt code, when this device holds it. */
  code: string | null;
  refundAddress: string;
  /** This browser registered the payment (its own record of the refund address and time). */
  startedHere: boolean;
  /** More `TicketSection`s, after the receipt's own (the buyer's actions). */
  children?: React.ReactNode;
}) {
  return (
    <Ticket medallion={<StatusMark tone={hero.tone} status={status} celebrate={celebrate} />}>
      <TicketSection className="items-center gap-3 py-2 text-center">
        <Typography as="h1" variant="h2" className="text-balance">
          {hero.title}
        </Typography>
        <div className="space-y-1">
          <p className="text-pretty">{hero.line}</p>
          {hero.hint && <p className="text-sm text-muted-foreground">{hero.hint}</p>}
        </div>
        {notice && (
          <p
            role="status"
            className="rounded-2xl bg-positive/10 px-3 py-1 text-sm text-positive-text"
          >
            {notice}
          </p>
        )}
      </TicketSection>

      <TicketSection className="gap-6 py-2 font-mono">
        <div className="space-y-1.5 text-center">
          <p className="text-base font-semibold break-words uppercase">{merchant}</p>
          <p className="text-sm text-pretty break-words text-muted-foreground">{description}</p>
          {dateLabel && <p className="text-sm text-muted-foreground">{dateLabel}</p>}
        </div>
        <PaymentItemsList
          items={items}
          refunds={refundedItems}
          className="divide-y-0 border-t border-dashed border-input pt-4"
        />
        <dl className="flex flex-col gap-2.5 border-t border-dashed border-input pt-6">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 text-xl font-semibold">
            <dt>TOTAL</dt>
            <dd className="tabular-nums">{formatPrice(amount)}</dd>
          </div>
          <PrintedRow label="Incl. service fee">{formatPrice(fee)}</PrintedRow>
          {refundedAmount !== null && refundedAmount > 0 && (
            <PrintedRow label="Refunded to you">{formatPrice(refundedAmount)}</PrintedRow>
          )}
          {reference && <PrintedRow label="Reference">{reference}</PrintedRow>}
          <PrintedRow label="Payment ID">
            <span className="flex items-center justify-end gap-1">
              <span className="truncate">{paymentId}</span>
              <CopyButton value={paymentId} label="Copy payment ID" />
            </span>
          </PrintedRow>
        </dl>
      </TicketSection>

      {code && (
        <TicketSection className="gap-4 py-2 text-center">
          <h2 className="font-sans-semibold text-base">Keep your receipt</h2>
          <ReceiptCode code={code} />
          <p className="text-xs text-pretty text-muted-foreground">{RECEIPT_CODE_NOTE}</p>
        </TicketSection>
      )}

      <TicketSection>
        <Collapsible>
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
      </TicketSection>

      {children}
    </Ticket>
  );
}

/** A small printed line under the total. */
function PrintedRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 text-xs text-muted-foreground">
      <dt className="shrink-0">{label}</dt>
      <dd className="min-w-0 text-right break-words tabular-nums">{children}</dd>
    </div>
  );
}

/** The status icon over the receipt's top edge; `celebrate` pops it in with a one-off ring. */
function StatusMark({
  tone,
  status,
  celebrate,
}: {
  tone: ReceiptTone;
  status: string;
  celebrate: boolean;
}) {
  const [entered, setEntered] = useState(!celebrate);
  const [ringDone, setRingDone] = useState(!celebrate);
  useEffect(() => {
    if (!celebrate) return;
    const enter = setTimeout(() => setEntered(true), 30);
    const ring = setTimeout(() => setRingDone(true), 1500);
    return () => {
      clearTimeout(enter);
      clearTimeout(ring);
    };
  }, [celebrate]);

  const Icon = status === "refunded" ? RotateCcw : status === "disputed" ? Scale : Check;

  return (
    <span className="relative block">
      {!ringDone && (
        <span
          aria-hidden
          className={cn("absolute inset-0 rounded-full motion-safe:animate-ping", RING_CLASS[tone])}
        />
      )}
      <Medallion className={cn("relative size-16 [&_svg]:size-8", TONE_CLASS[tone])}>
        <Icon
          className={cn(
            "transition duration-700 delay-150 motion-reduce:transition-none",
            entered ? "scale-100 opacity-100" : "scale-0 opacity-0"
          )}
          strokeWidth={2.5}
        />
      </Medallion>
    </span>
  );
}
