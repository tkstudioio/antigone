// The one place that chooses between a payment's currency and sats. A payment priced in a currency
// shows either; `amount` is always sats, and its line items are then in cents, never sats.
import { useSyncExternalStore } from "react";

import { formatMoney, type Price } from "@/lib/rate/money";
import { satsForPart } from "@/lib/rate/rate";
import { formatPrice, formatSats } from "@/lib/utils";

export type AmountUnit = "currency" | "sats";

type Amounts = {
  /** Null for a sats payment. */
  price: Price | null;
  /** The payment's sats; null until a priced one is registered. */
  amount: number | null;
  unit: AmountUnit;
};

/** The price is the server's word: a value that is no money is a dash, never a crash. */
function safely(text: () => string): string {
  try {
    return text();
  } catch {
    return "—";
  }
}

/** A payment's total. Without sats yet, the price is all there is to show. */
export function amountText({ price, amount, unit }: Amounts): string {
  if (!price) return formatSats(amount);
  if (unit === "sats" && amount !== null) return formatPrice(amount);
  return safely(() => formatMoney(price));
}

/**
 * A line item's value, in the unit the merchant listed it in: cents of a priced payment, else sats.
 * In sats a priced line is its share of the total, marked approximate: rounded lines do not add up.
 */
export function lineText({ price, amount, unit, value }: Amounts & { value: number }): string {
  if (!price) return formatPrice(value);
  return safely(() =>
    unit === "sats" && amount !== null
      ? `about ${formatPrice(satsForPart(value, { price, amount }))}`
      : formatMoney({ currency: price.currency, value })
  );
}

// --- The reader's choice, for this browser only --------------------------------------------------

const UNIT_KEY = "antigone-pay-amount-unit";
type UnitStorage = Pick<Storage, "getItem" | "setItem">;

export function createAmountUnitStore(storage: () => UnitStorage | null) {
  const listeners = new Set<() => void>();
  // What was chosen in this page: it holds where storage cannot be written.
  let chosen: AmountUnit | null = null;
  return {
    get(): AmountUnit {
      if (chosen) return chosen;
      try {
        return storage()?.getItem(UNIT_KEY) === "sats" ? "sats" : "currency";
      } catch {
        return "currency";
      }
    },
    set(unit: AmountUnit): void {
      chosen = unit;
      try {
        storage()?.setItem(UNIT_KEY, unit);
      } catch {
        // Blocked or full: the choice lasts as long as the page.
      }
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

const store = createAmountUnitStore(() => window.localStorage);
const serverUnit = (): AmountUnit => "currency";

export function useAmountUnit(): [AmountUnit, (unit: AmountUnit) => void] {
  return [useSyncExternalStore(store.subscribe, store.get, serverUnit), store.set];
}
