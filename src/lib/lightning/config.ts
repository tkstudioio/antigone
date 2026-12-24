// Read literally so Next inlines both at build time: never from a gateway response.
export const LIGHTNING_ENABLED = process.env.NEXT_PUBLIC_LIGHTNING_ENABLED === "true";
/** Undefined: the swap package's default registry for the wallet's network. */
export const LN_REGISTRY_URL: string | undefined =
  process.env.NEXT_PUBLIC_LN_REGISTRY_URL || undefined;

/** Limits of the solver market (sats). */
export const LN_MIN_SATS = 330;
export const LN_MAX_SATS = 5_000_000;
/** Pay window left below which no new Lightning payment is offered. */
export const LN_MIN_WINDOW_MS = 120_000;
/** No forward this close to `claimAt` (the end of the dispute window). */
export const LN_FORWARD_MARGIN_SEC = 3600;
/** The solver's fee for a Lightning send, as its card states it: only to suggest an amount. */
export const LN_SEND_FEE_FLAT = 50;
export const LN_SEND_FEE_BPS = 30;
/** The swap records of sends from a payment's refund wallet: `ln:<this>` in localStorage. */
export const sendStoreId = (paymentId: string) => `${paymentId}:send`;
