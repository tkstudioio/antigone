import { z } from "zod";
import { NOT_WELL_FORMED, isWellFormed } from "@/lib/payment-items";

// How long a payment link may be opened (registered) before it expires. Once the customer clicks
// "Pay now" the pay window applies instead (`config.payWindowMs`).
export const LINK_TTL_MIN_MINUTES = 10;
export const LINK_TTL_MAX_MINUTES = 43_200; // 30 days

export const linkTtlMinutesSchema = z
  .number()
  .int()
  .min(LINK_TTL_MIN_MINUTES)
  .max(LINK_TTL_MAX_MINUTES);

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

/** Where the pay page's link back to the shop goes (`successUrl`, `cancelUrl`). */
export const returnUrlSchema = z
  .string()
  .max(2048)
  .refine(isHttpUrl, "Must be an absolute http(s) URL")
  .refine(isWellFormed, NOT_WELL_FORMED);

/** A return URL typed in a form: empty means none. */
export const returnUrlFieldSchema = z.union([z.literal(""), returnUrlSchema], {
  error: "Use a full address, like https://shop.example/thanks",
});

export const LINK_TTL_PRESETS: readonly { minutes: number; label: string }[] = [
  10, 30, 60, 1_440, 10_080, 43_200,
].map((minutes) => ({ minutes, label: linkTtlLabel(minutes) }));

/** The link lifetime of a new payment: the request's, else the merchant's default, else the gateway's. */
export function resolveLinkTtlMinutes(
  requested: number | undefined,
  merchantDefault: number | null | undefined,
  gatewayDefault: number
): number {
  return requested ?? merchantDefault ?? gatewayDefault;
}

/** "30 minutes", "1 hour", "24 hours", "7 days": the largest whole unit (a day only past 24 h). */
export function linkTtlLabel(minutes: number): string {
  const unit = (n: number, name: string) => `${n} ${name}${n === 1 ? "" : "s"}`;
  if (minutes > 1_440 && minutes % 1_440 === 0) return unit(minutes / 1_440, "day");
  if (minutes % 60 === 0) return unit(minutes / 60, "hour");
  return unit(minutes, "minute");
}

/** A configured lifetime (env, possibly fractional) as whole minutes within the accepted range. */
export function clampLinkTtlMinutes(minutes: number): number {
  return Math.min(LINK_TTL_MAX_MINUTES, Math.max(LINK_TTL_MIN_MINUTES, Math.round(minutes)));
}
