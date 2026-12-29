import { z } from "zod";
import type { RatedAmount } from "@/lib/amount-unit";
import { satsForPart } from "@/lib/rate/rate";

// The line items of a payment (what was sold) and the per-item breakdown of a refund. Pure, no
// server-only imports: the server validates with it and the browsers and the mobile app render with
// it. Items are DISPLAY data, like the description: the contract only knows the total (`amount`),
// so nothing here is trusted for funds. A refund's breakdown is shown only when it adds up to the
// sats the transaction really pays the buyer (`refundBreakdown`). A refund entry is in the unit of the
// lines: sats (`amount`), or cents (`value`) on a payment priced in a currency.

export const MAX_PAYMENT_ITEMS = 50;
export const MAX_ITEM_NAME_LENGTH = 80;
export const MAX_ITEM_QUANTITY = 999;
/** Largest line price: the payment's `amount` cap (32-bit columns). */
const MAX_ITEM_PRICE = 2_000_000_000;

/**
 * Text that has a UTF-8 form: half of an emoji (a lone surrogate) has none, so it would be stored as
 * something else than what was sent.
 */
export const isWellFormed = (text: string): boolean => !/\p{Surrogate}/u.test(text);
export const NOT_WELL_FORMED = "Must be valid Unicode text";

/** One line: `quantity` × `unitPrice` of `name`, in sats, or in cents on a payment with a `price`. */
export const paymentItemSchema = z.object({
  name: z.string().trim().min(1).max(MAX_ITEM_NAME_LENGTH).refine(isWellFormed, NOT_WELL_FORMED),
  /** For one unit: integer satoshi, or cents on a payment priced in a currency. */
  unitPrice: z.number().int().positive().max(MAX_ITEM_PRICE),
  quantity: z.number().int().positive().max(MAX_ITEM_QUANTITY).default(1),
});

export type PaymentItem = { name: string; unitPrice: number; quantity: number };

export const paymentItemsSchema = z.array(paymentItemSchema).min(1).max(MAX_PAYMENT_ITEMS);

/** 0-based position of a line in the payment's items. */
const lineIndex = z
  .number()
  .int()
  .min(0)
  .max(MAX_PAYMENT_ITEMS - 1);
const refunded = z.number().int().positive().max(MAX_ITEM_PRICE);

/** Sats refunded of the line at `index`, on a payment asked in sats. */
export const satsItemRefundSchema = z.object({ index: lineIndex, amount: refunded });

/** One refunded line: `amount` in sats, or `value` in cents on a priced payment. Never both. */
export const itemRefundSchema = z.union([
  satsItemRefundSchema.extend({ value: z.never().optional() }),
  z.object({ index: lineIndex, value: refunded, amount: z.never().optional() }),
]);

export type ItemRefund =
  | { index: number; amount: number; value?: never }
  | { index: number; value: number; amount?: never };

export const itemRefundsSchema = z
  .array(itemRefundSchema)
  .min(1)
  .max(MAX_PAYMENT_ITEMS)
  .refine((list) => new Set(list.map((r) => r.index)).size === list.length, "Duplicate item")
  .refine(
    (list) => new Set(list.map((r) => r.value !== undefined)).size <= 1,
    "Use amount or value for every item"
  );

/** What a refund entry gives back, in the unit of the lines. */
export const refundOf = (refund: ItemRefund): number => refund.value ?? refund.amount;

/** Total of one line, in the unit of its `unitPrice`. */
export const lineTotal = (item: PaymentItem): number => item.unitPrice * item.quantity;

/** Total of all lines: what the payment's `amount`, or its `price.value`, must equal. */
export const itemsTotal = (items: readonly PaymentItem[]): number =>
  items.reduce((sum, item) => sum + lineTotal(item), 0);

/** Total of a refund breakdown, in the unit of the lines. */
export const refundsTotal = (refunds: readonly ItemRefund[]): number =>
  refunds.reduce((sum, r) => sum + refundOf(r), 0);

/** "2× Coffee, Croissant": the description of a payment created with items and no description. */
export function summarizeItems(items: readonly PaymentItem[], maxLength = 500): string {
  const text = items
    .map((item) => (item.quantity > 1 ? `${item.quantity}× ${item.name}` : item.name))
    .join(", ");
  if (text.length <= maxLength) return text;
  // Never half of a character made of two (emoji).
  return `${text.slice(0, maxLength - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
}

/**
 * True when every refund names a distinct existing line, in the payment's unit (`value` on a priced
 * one, else `amount`), and takes at most that line's total.
 */
export function validItemRefunds(
  items: readonly PaymentItem[],
  refunds: readonly ItemRefund[],
  priced = false
): boolean {
  const seen = new Set<number>();
  for (const refund of refunds) {
    const item = items[refund.index];
    if (!item || seen.has(refund.index)) return false;
    const given = priced ? refund.value : refund.amount;
    const other = priced ? refund.amount : refund.value;
    if (other !== undefined || given === undefined) return false;
    if (!Number.isSafeInteger(given) || given <= 0 || given > lineTotal(item)) return false;
    seen.add(refund.index);
  }
  return true;
}

/** Every line refunded in full: the breakdown of a whole refund. */
export const fullItemRefunds = (items: readonly PaymentItem[], priced = false): ItemRefund[] =>
  items.map((item, index) =>
    priced ? { index, value: lineTotal(item) } : { index, amount: lineTotal(item) }
  );

/**
 * The breakdown to SHOW for a refund of `buyerAmount` sats: `refunds` only when it is valid for
 * `items` and adds up to exactly `buyerAmount` (what the transaction pays the buyer); else null,
 * and the screen shows the amount alone. A breakdown is a claim of whoever stored it.
 *
 * `whole` is given for a payment priced in a currency, whose entries are cents: they add up when
 * their total, at the payment's rate, is `buyerAmount`. Never throws.
 */
export function refundBreakdown(
  items: readonly PaymentItem[],
  refunds: readonly ItemRefund[] | null | undefined,
  buyerAmount: number | null | undefined,
  whole?: RatedAmount
): ItemRefund[] | null {
  if (!refunds || refunds.length === 0 || items.length === 0) return null;
  if (typeof buyerAmount !== "number") return null;
  if (!validItemRefunds(items, refunds, whole !== undefined)) return null;
  try {
    const total = refundsTotal(refunds);
    if ((whole ? satsForPart(total, whole) : total) !== buyerAmount) return null;
  } catch {
    return null;
  }
  return [...refunds].sort((a, b) => a.index - b.index);
}

/** One line with what was refunded of it (0 when untouched). */
export type ItemLine = PaymentItem & { index: number; total: number; refunded: number };

/** The items joined with a (already checked) breakdown in the lines' unit, for rendering. */
export function itemLines(
  items: readonly PaymentItem[],
  refunds: readonly ItemRefund[] | null | undefined
): ItemLine[] {
  const byIndex = new Map((refunds ?? []).map((r) => [r.index, refundOf(r)]));
  return items.map((item, index) => ({
    ...item,
    index,
    total: lineTotal(item),
    refunded: byIndex.get(index) ?? 0,
  }));
}

function parseJson(text: string | null | undefined): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** The stored items column (JSON text): the items, or `[]` when absent or malformed. */
export function parseItems(text: string | null | undefined): PaymentItem[] {
  const parsed = paymentItemsSchema.safeParse(parseJson(text));
  return parsed.success ? parsed.data : [];
}

/** A stored refund breakdown (JSON text or value): the refunds, or `[]` when absent or malformed. */
export function parseItemRefunds(value: unknown): ItemRefund[] {
  const parsed = itemRefundsSchema.safeParse(typeof value === "string" ? parseJson(value) : value);
  return parsed.success ? parsed.data : [];
}
