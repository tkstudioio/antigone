// What the merchant types for a partial refund, and the sats it means. The currency of a priced
// payment is only a way to type the amount: the split that is signed is in sats. Pure.
import type { RatedAmount } from "@/lib/amount-unit";
import { lineTotal, refundsTotal, type ItemRefund, type PaymentItem } from "@/lib/payment-items";
import { parseMoney } from "@/lib/rate/money";
import { satsForPart } from "@/lib/rate/rate";

/**
 * The sats of a typed refund: a whole number of sats or, with `whole` (a priced payment with a verified
 * rate), an amount in its currency at that rate. Throws a `RangeError` with the sentence shown under
 * the field.
 */
export function typedRefundSats(text: string, whole: RatedAmount | null): number {
  if (!whole) {
    if (!/^\d+$/.test(text)) throw new RangeError("Enter a whole number of sats");
    return Number(text);
  }
  const cents = parseMoney(text);
  if (cents === null) throw new RangeError("Enter an amount like 20.00");
  if (cents === 0) throw new RangeError("The refund must be above 0");
  if (cents >= whole.price.value) {
    throw new RangeError(
      "To refund all of it, choose Everything: it sends the whole payment back, with no fee."
    );
  }
  return satsForPart(cents, whole);
}

/** Cents as the field takes them: "20.00". */
export function moneyInputText(cents: number): string {
  const value = BigInt(cents);
  return `${value / BigInt(100)}.${String(value % BigInt(100)).padStart(2, "0")}`;
}

/** What the merchant typed next to each line: how much of it to give back (absent = none). */
export type Picks = Record<number, string>;

/**
 * One line's typed refund in the lines' unit (sats, or cents on a priced payment): 0 for none, null
 * for what is refused. On a priced payment a typed 0 is none.
 */
export function pickedRefund(
  item: PaymentItem,
  text: string | undefined,
  priced: boolean
): number | null {
  const value = (text ?? "").trim();
  if (!value) return 0;
  const typed = priced ? parseMoney(value) : /^\d+$/.test(value) ? Number(value) : null;
  if (typed === null || typed > lineTotal(item) || (!priced && typed === 0)) return null;
  return typed;
}

/** The breakdown the picks give, whether every pick is valid, and its total in the lines' unit. */
export function readPicks(items: readonly PaymentItem[], picks: Picks, priced: boolean) {
  const refunds: ItemRefund[] = [];
  let valid = true;
  items.forEach((item, index) => {
    const given = pickedRefund(item, picks[index], priced);
    if (given === null) valid = false;
    else if (given > 0) {
      refunds.push(priced ? { index, value: given } : { index, amount: given });
    }
  });
  return { refunds, valid, total: refundsTotal(refunds) };
}
