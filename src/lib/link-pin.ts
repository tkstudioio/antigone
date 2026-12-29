import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { summarizeItems, type PaymentItem } from "@/lib/payment-items";
import type { Price } from "@/lib/rate/money";
import type { MerchantCreatePaymentInput } from "@/validators/payments";

// The payment link is `<origin>/pay/<id>#c=<pin>.<token>` (docs/checkout.md#the-payment-link):
//  - the pin commits to the order. The pay page recomputes it from what the gateway shows and refuses
//    another merchant, amount or order than the one the link left the merchant with;
//  - the token lets its holder read the order. The server makes it from a key that is not in the database.
// The fragment never reaches the server by itself: the page sends the token in a header. Pure, no
// server-only imports: the server makes links with it, browsers check them.

/** What the buyer's page shows of an order, all of it frozen at creation. */
export type LinkTerms = {
  id: string;
  merchantPubkey: string;
  /** Sats. Not pinned on a priced payment, which has none until its buyer registers. */
  amount: number | null;
  /** The price of a payment asked in a currency; null for one asked in sats. */
  price: Price | null;
  description: string;
  items: readonly PaymentItem[];
  reference: string | null;
  successUrl: string | null;
  cancelUrl: string | null;
};

/**
 * The order of a checkout view. The view carries no price, so a priced payment's link does not match it:
 * fails closed.
 */
export const viewLinkTerms = <V extends Omit<LinkTerms, "merchantPubkey" | "price">>(
  view: V & { merchant: { pubkey: string } }
): V & LinkTerms => ({ ...view, merchantPubkey: view.merchant.pubkey, price: null });

/** 128 bits: a rewritten order would need a second preimage. Hex: some scanners change the case. */
const PIN_HEX_LENGTH = 32;

/**
 * The first 128 bits of the SHA-256 of the order, hex. A priced order is pinned by its currency and cents
 * (v2), so its link says the same before and after the sats are fixed.
 */
export function linkPin(terms: LinkTerms): string {
  const { price } = terms;
  const text = JSON.stringify([
    price ? "antigone-pay:link-pin:v2" : "antigone-pay:link-pin:v1",
    terms.id,
    terms.merchantPubkey.toLowerCase(),
    ...(price ? [price.currency, price.value] : [terms.amount]),
    terms.description,
    terms.items.map((item) => [item.name, item.unitPrice, item.quantity]),
    terms.reference,
    terms.successUrl,
    terms.cancelUrl,
  ]);
  return bytesToHex(sha256(new TextEncoder().encode(text))).slice(0, PIN_HEX_LENGTH);
}

/** The part of a payment link after `#c=`. */
export type PaymentLink = { pin: string; token: string };

/** The header a client sends the link's token in. */
export const PAYMENT_ACCESS_HEADER = "x-payment-access";

/** The 403 of a request that needs the token and does not carry it. */
export const INCOMPLETE_LINK = "This payment link is incomplete: open the full link";

/** `<pin>.<token>`. */
export const formatPaymentLink = ({ pin, token }: PaymentLink) => `${pin}.${token}`;

/** `<pin>.<token>` read back (any case), or null for anything else. */
export function parsePaymentLink(text: string | null | undefined): PaymentLink | null {
  const match = /^([0-9a-f]{32})\.([0-9a-f]{32})$/.exec((text ?? "").toLowerCase());
  return match ? { pin: match[1], token: match[2] } : null;
}

/** The link in a page's fragment (`location.hash`): null when it is missing, cut or damaged. */
export function linkOfHash(hash: string): PaymentLink | null {
  const given = /(?:^#?|&)c=([^&]*)/i.exec(hash);
  return parsePaymentLink(given?.[1]);
}

/** The payment link: `<origin>/pay/<id>#c=<pin>.<token>`. */
export const paymentLink = (origin: string, terms: LinkTerms, token: string): string =>
  `${origin.replace(/\/+$/, "")}/pay/${terms.id}#c=${formatPaymentLink({ pin: linkPin(terms), token })}`;

/**
 * What the links of a payment this browser has (the page's own, the one it kept) say about the order shown.
 * `none`: it has none, or not a whole one. `mismatch`: at least one is of another order.
 */
export type LinkPinState = "ok" | "none" | "mismatch";

export function checkLinkPin(
  links: readonly (PaymentLink | null)[],
  terms: LinkTerms
): LinkPinState {
  const pins = links.flatMap((link) => (link ? [link.pin] : []));
  if (pins.length === 0) return "none";
  const expected = linkPin(terms);
  return pins.every((pin) => pin === expected) ? "ok" : "mismatch";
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
  amount: body.price ? null : (body.amount ?? null),
  price: body.price ?? null,
  description: body.description ?? summarizeItems(body.items ?? []),
  items: body.items ?? [],
  reference: body.reference ?? null,
  successUrl: body.successUrl,
  cancelUrl: body.cancelUrl,
});

/**
 * Whether `url` is the link of exactly this order on this gateway: the merchant's browser asks before
 * showing it.
 */
export function isLinkOf(url: string, origin: string, terms: LinkTerms): boolean {
  try {
    const { origin: at, pathname, hash } = new URL(url);
    return (
      at === new URL(origin).origin &&
      pathname === `/pay/${terms.id}` &&
      checkLinkPin([linkOfHash(hash)], terms) === "ok"
    );
  } catch {
    return false;
  }
}
