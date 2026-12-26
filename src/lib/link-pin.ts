import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { summarizeItems, type PaymentItem } from "@/lib/payment-items";
import type { MerchantCreatePaymentInput } from "@/validators/payments";

// The payment link commits to the order it was made for: `<origin>/pay/<id>#c=<pin>`. The pay page
// recomputes the pin from what the gateway shows and refuses another merchant, amount or order than
// the one the link left the merchant with (docs/checkout.md#the-links-pin). The fragment is never sent to the
// server. Pure, no server-only imports: the server makes links with it, browsers check them.

/** What the buyer's page shows of an order, all of it frozen at creation. */
export type LinkTerms = {
  id: string;
  merchantPubkey: string;
  amount: number;
  description: string;
  items: readonly PaymentItem[];
  reference: string | null;
  successUrl: string | null;
  cancelUrl: string | null;
};

/** 128 bits: a rewritten order would need a second preimage. Hex: some scanners change the case. */
const PIN_HEX_LENGTH = 32;

/** The first 128 bits of the SHA-256 of the order, hex. */
export function linkPin(terms: LinkTerms): string {
  const text = JSON.stringify([
    "antigone-pay:link-pin:v1",
    terms.id,
    terms.merchantPubkey.toLowerCase(),
    terms.amount,
    terms.description,
    terms.items.map((item) => [item.name, item.unitPrice, item.quantity]),
    terms.reference,
    terms.successUrl,
    terms.cancelUrl,
  ]);
  return bytesToHex(sha256(new TextEncoder().encode(text))).slice(0, PIN_HEX_LENGTH);
}

/** The payment link: `<origin>/pay/<id>#c=<pin>`. */
export const paymentLink = (origin: string, terms: LinkTerms): string =>
  `${origin.replace(/\/+$/, "")}/pay/${terms.id}#c=${linkPin(terms)}`;

/**
 * What a link says about the order shown. `none`: it carries no pin (made before pins, typed by hand or
 * built from the id). `mismatch`: another order's pin, or a damaged one.
 */
export type LinkPinState = "ok" | "none" | "mismatch";

/**
 * Compare the fragment of the page's address (`location.hash`) with the order the gateway shows.
 * Whatever follows the pin (a shop or a chat app may append to the link) is ignored.
 */
export function checkLinkPin(hash: string, terms: LinkTerms): LinkPinState {
  const given = /(?:^#?|&)c=([^&]*)/i.exec(hash);
  if (!given) return "none";
  const pin = /^([0-9a-f]{32})(?![0-9a-f])/i.exec(given[1])?.[1].toLowerCase();
  return pin === linkPin(terms) ? "ok" : "mismatch";
}

/**
 * The order a creation request asks for, as the server stores it. The return URLs must be in the request
 * (null for none): left out, the server uses the merchant's defaults, which the caller would have to know.
 */
export const requestedTerms = (
  id: string,
  merchantPubkey: string,
  body: Omit<MerchantCreatePaymentInput, "successUrl" | "cancelUrl"> & {
    successUrl: string | null;
    cancelUrl: string | null;
  }
): LinkTerms => ({
  id,
  merchantPubkey,
  amount: body.amount,
  description: body.description ?? summarizeItems(body.items ?? []),
  items: body.items ?? [],
  reference: body.reference ?? null,
  successUrl: body.successUrl,
  cancelUrl: body.cancelUrl,
});

/** Whether `url` is the link of exactly this order: the merchant's browser asks before showing it. */
export function isLinkOf(url: string, terms: LinkTerms): boolean {
  try {
    const { pathname, hash } = new URL(url);
    return pathname === `/pay/${terms.id}` && checkLinkPin(hash, terms) === "ok";
  } catch {
    return false;
  }
}
