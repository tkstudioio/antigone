import { PaymentItemsList } from "@/components/payment-items-list";
import { amountText, type AmountUnit } from "@/lib/amount-unit";
import type { ItemRefund, PaymentItem } from "@/lib/payment-items";
import type { Price } from "@/lib/rate/money";

/**
 * The printed part of the paper receipt, the same before and after payment: merchant, what, the
 * lines and the TOTAL. It goes in a monospace `TicketSection`; `children` are more rows
 * (`PrintedRow`) under the total. A payment priced in a currency (`price`) shows in `unit`.
 */
export function PrintedOrder({
  merchant,
  description,
  dateLabel = null,
  items = [],
  refunds = null,
  amount,
  price = null,
  unit = "currency",
  children,
}: {
  merchant: string;
  description: string;
  /** When the payment was made, already formatted. */
  dateLabel?: string | null;
  /** The items bought, as the merchant listed them; empty when the payment is not itemised. */
  items?: readonly PaymentItem[];
  /** Which items were refunded (a breakdown that adds up to what came back), or null. */
  refunds?: readonly ItemRefund[] | null;
  /** Sats; null until a priced payment is registered. */
  amount: number | null;
  price?: Price | null;
  unit?: AmountUnit;
  children?: React.ReactNode;
}) {
  return (
    <>
      <div className="space-y-1.5 text-center">
        <p className="text-base font-semibold break-words uppercase">{merchant}</p>
        <p className="text-sm text-pretty break-words text-muted-foreground">{description}</p>
        {dateLabel && <p className="text-sm text-muted-foreground">{dateLabel}</p>}
      </div>
      <PaymentItemsList
        items={items}
        refunds={refunds}
        priced={price ? { price, amount, unit } : null}
        className="divide-y-0 border-t border-dashed border-input pt-4"
      />
      <dl className="flex flex-col gap-2.5 border-t border-dashed border-input pt-6">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 text-xl font-semibold">
          <dt>TOTAL</dt>
          <dd className="tabular-nums">{amountText({ price, amount, unit })}</dd>
        </div>
        {children}
      </dl>
    </>
  );
}

/** A small printed line under the total. */
export function PrintedRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 text-xs text-muted-foreground">
      <dt className="shrink-0">{label}</dt>
      <dd className="min-w-0 text-right break-words tabular-nums">{children}</dd>
    </div>
  );
}
