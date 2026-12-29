import { lineText, type AmountUnit } from "@/lib/amount-unit";
import type { ItemRefund, PaymentItem } from "@/lib/payment-items";
import { itemLines } from "@/lib/payment-items";
import type { Price } from "@/lib/rate/money";
import { cn, formatPrice } from "@/lib/utils";

/**
 * The lines of a payment: name, quantity × unit price, line total. With `refunds` (a breakdown
 * that already passed `refundBreakdown`, or a pending offer's) each refunded line says so:
 * "Refunded" when the whole line went back, the sats otherwise.
 */
export function PaymentItemsList({
  items,
  refunds,
  refundLabel = "refunded",
  priced = null,
  className,
}: {
  items: readonly PaymentItem[];
  refunds?: readonly ItemRefund[] | null;
  /** The word after a refunded line's sats: "refunded" once settled, "offered back" before. */
  refundLabel?: string;
  /**
   * For a payment priced in a currency, whose lines and refunds are in cents: how to show them. Refunds
   * in the other unit are not marked.
   */
  priced?: { price: Price; amount: number | null; unit: AmountUnit } | null;
  className?: string;
}) {
  if (items.length === 0) return null;
  const text = (value: number) => (priced ? lineText({ ...priced, value }) : formatPrice(value));
  // A sats figure is never set against cents, nor cents against sats.
  const marks = refunds?.filter((r) => (r.value !== undefined) === (priced !== null));
  return (
    <ul className={cn("flex flex-col divide-y divide-border", className)}>
      {itemLines(items, marks).map((line) => {
        const whole = line.refunded > 0 && line.refunded >= line.total;
        return (
          <li key={line.index} className="flex items-start justify-between gap-3 py-2 text-sm">
            <div className="min-w-0">
              <p className="break-words text-foreground">{line.name}</p>
              {line.quantity > 1 && (
                <p className="text-xs text-muted-foreground tabular-nums">
                  {line.quantity} × {text(line.unitPrice)}
                </p>
              )}
            </div>
            <div className="flex shrink-0 flex-col items-end">
              <span className={cn("tabular-nums", whole && "text-muted-foreground line-through")}>
                {text(line.total)}
              </span>
              {line.refunded > 0 && (
                <span className="text-xs text-negative-text tabular-nums">
                  {whole
                    ? refundLabel.charAt(0).toUpperCase() + refundLabel.slice(1)
                    : `${text(line.refunded)} ${refundLabel}`}
                </span>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
