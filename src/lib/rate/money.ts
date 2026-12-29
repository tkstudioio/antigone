// Fiat money is integer cents. No floating point: the arithmetic here is BigInt.

export const CURRENCIES = ["USD", "EUR"] as const;
export type Currency = (typeof CURRENCIES)[number];
/** `value` is in cents of `currency`. */
export type Price = { currency: Currency; value: number };

export const MIN_PRICE_VALUE = 100;
export const MAX_PRICE_VALUE = 10_000_000;

export const CURRENCY_SIGNS: Record<Currency, string> = { USD: "$", EUR: "€" };

/** en-US: "€50.00", "$1,234.50". */
export function formatMoney({ currency, value }: Price): string {
  const cents = BigInt(value);
  const units = (cents / BigInt(100)).toLocaleString("en-US");
  const rest = String(cents % BigInt(100)).padStart(2, "0");
  return `${CURRENCY_SIGNS[currency]}${units}.${rest}`;
}

/**
 * The cents of a typed amount, with a comma or a dot before at most two decimals. Null for anything
 * else (thousands separators included) and beyond the safe integers.
 */
export function parseMoney(text: string): number | null {
  const match = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const [, units, decimals = ""] = match;
  const cents = BigInt(units) * BigInt(100) + BigInt(decimals.padEnd(2, "0"));
  return cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) : null;
}
