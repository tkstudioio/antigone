"use client";

import { ChevronDown, ShieldCheck } from "lucide-react";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Typography,
} from "@tkstudio/design-system";
import { PaymentAmountRows } from "@/components/common/payment-amount";
import { Ticket, TicketSection } from "@/components/common/ticket";
import { Identicon } from "@/components/identicon";
import { PrintedOrder, PrintedRow } from "@/components/printed-order";
import type { ReceiptHeroText } from "@/components/receipt-presentation";
import type { AmountUnit } from "@/lib/amount-unit";
import type { ItemRefund, PaymentItem } from "@/lib/payment-items";
import type { Price } from "@/lib/rate/money";
import type { VerifiedRate } from "@/lib/rate/rate";
import { formatPrice } from "@/lib/utils";

/**
 * The buyer's receipt, the same paper as before the payment (`CheckoutTicket`): the merchant's
 * identicon and the printed part (merchant, lines, total, date and reference). The values are the
 * verified contract's. A part on top says what happened (`hero`) once the payment is no longer
 * simply paid, and confirms what the buyer just did (`notice`).
 */
export function ReceiptTicket({
  hero,
  notice,
  merchantPubkey,
  merchant,
  description,
  items = [],
  refundedItems = null,
  amount,
  price = null,
  unit = "currency",
  rate = null,
  unitSwitch = null,
  refundedAmount,
  dateLabel,
  reference,
  children,
}: {
  /** Null while the payment is `paid`: there is nothing more to say. */
  hero: ReceiptHeroText | null;
  notice: string | null;
  merchantPubkey: string;
  merchant: string;
  description: string;
  /** The items bought, as the merchant listed them; empty when the payment is not itemised. */
  items?: readonly PaymentItem[];
  /** Which items were refunded (a breakdown that adds up to what came back), or null. */
  refundedItems?: readonly ItemRefund[] | null;
  amount: number;
  /** Set for a payment priced in a currency: its total and lines show in `unit`. */
  price?: Price | null;
  unit?: AmountUnit;
  /** The payment's verified rate; null when it could not be verified, or for sats. */
  rate?: VerifiedRate | null;
  /** The "€ | sats" switch. */
  unitSwitch?: React.ReactNode;
  /** Sats that came back to the buyer, or null. */
  refundedAmount: number | null;
  /** When the payment was made, already formatted. */
  dateLabel: string | null;
  reference: string | null;
  /** More `TicketSection`s, after the receipt's own (the buyer's actions). */
  children?: React.ReactNode;
}) {
  return (
    <Ticket medallion={<Identicon value={merchantPubkey} size={64} />}>
      {(hero || notice) && (
        <TicketSection className="items-center gap-3 py-2 text-center">
          {hero && (
            <>
              <Typography as="h1" variant="h2" className="text-balance">
                {hero.title}
              </Typography>
              <div className="space-y-1">
                <p className="text-pretty">{hero.line}</p>
                {hero.hint && <p className="text-sm text-muted-foreground">{hero.hint}</p>}
              </div>
            </>
          )}
          {notice && (
            <p
              role="status"
              className="rounded-2xl bg-positive/10 px-3 py-1 text-sm text-positive-text"
            >
              {notice}
            </p>
          )}
        </TicketSection>
      )}

      <TicketSection className="gap-6 py-2 font-mono">
        {unitSwitch && <div className="flex justify-center font-sans">{unitSwitch}</div>}
        <PrintedOrder
          merchant={merchant}
          description={description}
          dateLabel={dateLabel}
          items={items}
          refunds={refundedItems}
          amount={amount}
          price={price}
          unit={unit}
        >
          {price && rate && (
            <PaymentAmountRows price={price} amount={amount} unit={unit} rate={rate} />
          )}
          {refundedAmount !== null && refundedAmount > 0 && (
            <PrintedRow label="Refunded to you">{formatPrice(refundedAmount)}</PrintedRow>
          )}
          {reference && <PrintedRow label="Reference">{reference}</PrintedRow>}
        </PrintedOrder>
      </TicketSection>

      {children}
    </Ticket>
  );
}

/** What this device checked about the payment, folded: the last line of the receipt page. */
export function ReceiptCheckedNote({
  refundAddress,
  startedHere,
  refundSigned,
}: {
  refundAddress: string;
  /** This browser registered the payment (its own record of the refund address and time). */
  startedHere: boolean;
  /** It did not, but the refund address is in what the buyer's key signed. */
  refundSigned: boolean;
}) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex w-full items-center justify-center gap-1.5 text-sm text-muted-foreground">
        <ShieldCheck className="size-4 text-positive-text" />
        Checked on this device
        <ChevronDown className="size-4 transition-transform group-aria-expanded:rotate-180 motion-reduce:transition-none" />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-2 pt-3 text-center text-sm text-muted-foreground">
        <p>
          {startedHere
            ? "This device checked the payment terms, the amounts and the refund address against what it saved when you started to pay."
            : refundSigned
              ? "This device checked the payment terms and amounts against your receipt code, and the refund address against what you signed when you started to pay. It did not start this payment, so the protection date is as reported by Antigone Pay."
              : "This device checked the payment terms and amounts against your receipt code. It did not start this payment, so the protection date and the refund address below are as reported by Antigone Pay."}
        </p>
        <p className="break-all">
          Refunds can only go to <span className="font-mono text-xs">{refundAddress}</span>
        </p>
      </CollapsibleContent>
    </Collapsible>
  );
}
