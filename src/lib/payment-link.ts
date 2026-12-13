import { z } from "zod";

// How long a payment link may be opened (registered) before it expires. Once the customer clicks
// "Pay now" the pay window applies instead (`config.payWindowMs`).
export const LINK_TTL_MIN_MINUTES = 10;
export const LINK_TTL_MAX_MINUTES = 43_200; // 30 days

export const linkTtlMinutesSchema = z
  .number()
  .int()
  .min(LINK_TTL_MIN_MINUTES)
  .max(LINK_TTL_MAX_MINUTES);

export const LINK_TTL_PRESETS: readonly { minutes: number; label: string }[] = [
  { minutes: 10, label: "10 minutes" },
  { minutes: 30, label: "30 minutes" },
  { minutes: 60, label: "1 hour" },
  { minutes: 1_440, label: "24 hours" },
  { minutes: 10_080, label: "7 days" },
  { minutes: 43_200, label: "30 days" },
];

/** The link lifetime of a new payment: the request's, else the merchant's default, else the gateway's. */
export function resolveLinkTtlMinutes(
  requested: number | undefined,
  merchantDefault: number | null | undefined,
  gatewayDefault: number
): number {
  return requested ?? merchantDefault ?? gatewayDefault;
}
