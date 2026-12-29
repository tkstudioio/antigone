// What the account setup and the settings form decide without a screen.
import type { Currency } from "@/lib/rate/money";

/** What a merchant picks for new payments; "sats" is stored as no currency. */
export type CurrencyChoice = Currency | "sats";

export type SetupStep = "business" | "payout" | "currency" | "ready";

/** The steps of the account setup: the currency is asked only where payments can have one. */
export function setupSteps(fiat: boolean): { ids: SetupStep[]; labels: string[] } {
  return fiat
    ? {
        ids: ["business", "payout", "currency", "ready"],
        labels: ["Your business", "Your money", "Your prices", "Ready"],
      }
    : { ids: ["business", "payout", "ready"], labels: ["Your business", "Your money", "Ready"] };
}

/** The currency new payments are asked in; null is sats. A stored one counts only where payments can have it. */
export const pricingCurrency = (
  fiat: boolean,
  stored: Currency | null | undefined
): Currency | null => (fiat ? (stored ?? null) : null);

/**
 * The currency part of the checkout settings body. Empty without prices in a currency: the key is then not sent, so
 * a stored currency stays.
 */
export function currencyBody(
  fiat: boolean,
  choice: CurrencyChoice
): { defaultCurrency?: Currency | null } {
  return fiat ? { defaultCurrency: choice === "sats" ? null : choice } : {};
}
