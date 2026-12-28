// Sending a wallet's sats to Lightning: destinations, amount math, LNURL-pay and the
// status of a send swap. Pure apart from `requestAddressInvoice`'s fetch; nothing here loads the
// swap package.
import { decode } from "light-bolt11-decoder";
import type { Swap } from "@arkade-os/swap";

import {
  LN_MAX_SATS,
  LN_MIN_SATS,
  LN_SEND_FEE_BPS,
  LN_SEND_FEE_FLAT,
} from "@/lib/lightning/config";
import { invoiceSats } from "@/lib/lightning/guards";

export type LightningDestination =
  | {
      kind: "invoice";
      bolt11: string;
      /** Whole sats, or null for an invoice without an amount (or with a fraction of a sat). */
      sats: number | null;
      /** Unix seconds. */
      expiresAtSec: number;
    }
  | { kind: "address"; name: string; domain: string };

const ADDRESS = /^([a-z0-9._+-]+)@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/;

/** A BOLT11 invoice or a Lightning address (`name@domain`), with or without `lightning:`. */
export function parseLightningDestination(input: string): LightningDestination | null {
  const text = input
    .trim()
    .replace(/^lightning:/i, "")
    .toLowerCase();
  const address = ADDRESS.exec(text);
  if (address) return { kind: "address", name: address[1], domain: address[2] };
  if (!text.startsWith("ln")) return null;
  try {
    const sections = decode(text).sections as { name: string; value?: unknown }[];
    const value = (name: string) => sections.find((s) => s.name === name)?.value;
    const timestamp = Number(value("timestamp"));
    if (!Number.isFinite(timestamp)) return null;
    // BOLT11: an invoice without an expiry field lasts one hour.
    const expiry = Number(value("expiry") ?? 3600);
    return {
      kind: "invoice",
      bolt11: text,
      sats: invoiceSats(text),
      expiresAtSec: timestamp + expiry,
    };
  } catch {
    return null;
  }
}

/** The solver's fee for a send that takes `giveSats` out of the wallet (its card's formula). */
export function sendFeeEstimate(giveSats: number): number {
  return LN_SEND_FEE_FLAT + Math.ceil((giveSats * LN_SEND_FEE_BPS) / 10_000);
}

/**
 * The largest invoice a wallet holding `balance` can pay, fee included, or null when even the
 * smallest invoice does not fit. An estimate: the quote of the real invoice decides.
 */
export function maxInvoiceSats(balance: number): number | null {
  if (!Number.isSafeInteger(balance)) return null;
  const sats = Math.min(balance - sendFeeEstimate(balance), LN_MAX_SATS);
  return sats >= LN_MIN_SATS ? sats : null;
}

/** A failure the buyer can act on; the message is shown as it is. */
export class LightningSendError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LightningSendError";
  }
}

/** The LNURL-pay endpoint of a Lightning address (LUD-16). */
export function lnurlPayUrl(address: { name: string; domain: string }): string {
  return `https://${address.domain}/.well-known/lnurlp/${address.name}`;
}

/** The first LNURL-pay answer: where to ask for an invoice and for how much (sats, inclusive). */
export function parsePayRequest(json: unknown): {
  callback: string;
  minSats: number;
  maxSats: number;
} {
  const body = (json ?? {}) as Record<string, unknown>;
  if (body.status === "ERROR") {
    throw new LightningSendError(
      `The Lightning address answered: ${String(body.reason ?? "error")}`
    );
  }
  const min = Number(body.minSendable);
  const max = Number(body.maxSendable);
  let https = false;
  try {
    https = new URL(String(body.callback)).protocol === "https:";
  } catch {
    // Not a URL.
  }
  if (body.tag !== "payRequest" || !https || !(min > 0) || !(max >= min)) {
    throw new LightningSendError("The Lightning address gave an answer this page cannot use");
  }
  return {
    callback: String(body.callback),
    minSats: Math.ceil(min / 1000),
    maxSats: Math.floor(max / 1000),
  };
}

/** The callback URL that asks for an invoice of exactly `sats`. */
export function invoiceRequestUrl(callback: string, sats: number): string {
  const url = new URL(callback);
  url.searchParams.set("amount", String(sats * 1000));
  return url.toString();
}

/** What to ask a Lightning address for, out of `balance`; throws when its limits do not fit. */
export function addressAmount(
  balance: number,
  limits: { minSats: number; maxSats: number }
): number {
  const most = maxInvoiceSats(balance);
  if (most === null)
    throw new LightningSendError("The balance is too small to send over Lightning");
  const sats = Math.min(most, limits.maxSats);
  if (sats < Math.max(limits.minSats, LN_MIN_SATS)) {
    throw new LightningSendError(
      `This Lightning address accepts ${limits.minSats.toLocaleString("en-US")} to ${limits.maxSats.toLocaleString("en-US")} sats, which this wallet cannot send`
    );
  }
  return sats;
}

/** Throws unless both the solver and the address accept exactly `sats`. */
function assertAddressAmount(sats: number, limits: { minSats: number; maxSats: number }): void {
  const min = Math.max(limits.minSats, LN_MIN_SATS);
  const max = Math.min(limits.maxSats, LN_MAX_SATS);
  if (!Number.isSafeInteger(sats) || sats < min || sats > max) {
    throw new LightningSendError(
      max < min
        ? "This Lightning address does not accept an amount this wallet can send"
        : `This Lightning address can receive ${fmt(min)} to ${fmt(max)}`
    );
  }
}

async function getJson(url: string, domain: string, fetchImpl: typeof fetch): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(url, { credentials: "omit", referrerPolicy: "no-referrer" });
  } catch {
    // A network error and a CORS refusal look the same to a page.
    throw new LightningSendError(
      `${domain} cannot be reached from this page (it may not allow web pages to ask). Create an invoice in your Lightning wallet and paste it instead.`
    );
  }
  if (!response.ok) {
    throw new LightningSendError(`${domain} answered with an error (HTTP ${response.status})`);
  }
  return response.json().catch(() => {
    throw new LightningSendError(`${domain} gave an answer this page cannot read`);
  });
}

export async function fetchPayRequest(
  address: { name: string; domain: string },
  fetchImpl: typeof fetch = fetch
) {
  return parsePayRequest(await getJson(lnurlPayUrl(address), address.domain, fetchImpl));
}

/** Asks the address for an invoice of exactly `sats` and checks that it is one. */
export async function requestAddressInvoice(
  address: { name: string; domain: string },
  callback: string,
  sats: number,
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  const body = (await getJson(invoiceRequestUrl(callback, sats), address.domain, fetchImpl)) as {
    status?: string;
    reason?: string;
    pr?: unknown;
  } | null;
  if (body?.status === "ERROR") {
    throw new LightningSendError(`The Lightning address answered: ${body.reason ?? "error"}`);
  }
  const invoice = typeof body?.pr === "string" ? parseLightningDestination(body.pr) : null;
  if (invoice?.kind !== "invoice" || invoice.sats !== sats) {
    throw new LightningSendError(
      "The Lightning address returned an invoice for another amount: nothing was sent"
    );
  }
  return invoice.bolt11;
}

/** A Lightning send swap as the card needs it. */
export type SendSwap = {
  id: string;
  /** The package's `Outcome`. */
  outcome: string;
  /** The invoice amount. */
  sats: number;
  /** What left the wallet: invoice plus fee. */
  giveSats: number;
  feeSats: number;
  /** Unix seconds from which the sats come back if the payment never completes. */
  refundAtSec: number | null;
  createdAtSec: number;
  failure: string | null;
  /** This page cannot follow it (`notResumed`), nor say whether anything was sent. */
  lost?: boolean;
};

/** Null for a swap that is not a send from this wallet (a receive of the same key). */
export function toSendSwap(swap: Swap): SendSwap | null {
  if (swap.route.take.corridor !== "lightning") return null;
  return {
    id: swap.id,
    outcome: swap.outcome,
    sats: Number(swap.take.amount),
    giveSats: Number(swap.give.amount),
    feeSats: Number(swap.fee.amount),
    refundAtSec: swap.refundLocktime ?? null,
    createdAtSec: swap.createdAt,
    failure: swap.failure ?? swap.blockedReason ?? null,
  };
}

export type SendStatus = "sending" | "paid" | "returning" | "returned" | "stuck";

/** Where a send stands for the buyer. `stuck` and `returning` still hold sats out of the wallet. */
export function sendStatus(outcome: string): SendStatus {
  if (outcome === "paid") return "paid";
  if (outcome === "refunded" || outcome === "cancelled") return "returned";
  if (outcome === "refunding" || outcome === "cancelling") return "returning";
  if (outcome === "failed" || outcome === "needs_recovery" || outcome === "lapsed") return "stuck";
  return "sending";
}

const fmt = (value: number) => `${value.toLocaleString("en-US")} sats`;

type Priced = { sats: number; feeSats: number; giveSats: number };

/** What the buyer confirms: the invoice, its price and what stays in the wallet. */
export type SendPlan<Q extends Priced = Priced> = Q & {
  bolt11: string;
  /** The Lightning address the invoice came from, or null for a pasted invoice. */
  address: string | null;
  /** Sats left in the wallet after the send. */
  leftover: number;
};

/**
 * From what the user typed to a priced invoice the wallet can pay. A pasted invoice is paid as it
 * is; a Lightning address is asked for `sats`, or for the most the wallet can send. Throws `LightningSendError`
 * (or whatever `price` throws) and never moves anything.
 */
export async function planSend<Q extends Priced>(input: {
  text: string;
  /** The wallet's spendable sats. */
  balance: number;
  /** What a Lightning address must receive; default: the most the wallet can send. */
  sats?: number;
  nowSec: number;
  /** The solver's binding quote for an invoice. */
  price(bolt11: string): Promise<Q>;
  fetchImpl?: typeof fetch;
}): Promise<SendPlan<Q>> {
  const { text, balance, nowSec, price, fetchImpl } = input;
  const destination = parseLightningDestination(text);
  if (!destination) {
    throw new LightningSendError("Enter a Lightning invoice or a Lightning address (name@domain)");
  }
  const done = (bolt11: string, address: string | null, quote: Q): SendPlan<Q> => ({
    ...quote,
    bolt11,
    address,
    leftover: balance - quote.giveSats,
  });

  if (destination.kind === "invoice") {
    const most = maxInvoiceSats(balance);
    const hint = most === null ? "" : ` Create an invoice for ${fmt(most)} or less to fit the fee.`;
    if (destination.sats === null) {
      throw new LightningSendError(
        `This invoice has no amount (or a fraction of a sat).${
          most === null ? "" : ` Create one for exactly ${fmt(most)} to send everything.`
        }`
      );
    }
    if (!(destination.expiresAtSec > nowSec + 60)) {
      throw new LightningSendError("This invoice has expired. Create a new one.");
    }
    if (destination.sats < LN_MIN_SATS || destination.sats > LN_MAX_SATS) {
      throw new LightningSendError(
        `Lightning sends are ${fmt(LN_MIN_SATS)} to ${fmt(LN_MAX_SATS)}; this invoice is for ${fmt(destination.sats)}.`
      );
    }
    if (destination.sats >= balance) {
      throw new LightningSendError(
        `This invoice is for ${fmt(destination.sats)} and the wallet holds ${fmt(balance)}, before the Lightning fee.${hint}`
      );
    }
    const quote = await price(destination.bolt11);
    if (quote.giveSats > balance) {
      throw new LightningSendError(
        `This invoice costs ${fmt(quote.giveSats)} with the ${fmt(quote.feeSats)} Lightning fee, and the wallet holds ${fmt(balance)}.${hint}`
      );
    }
    return done(destination.bolt11, null, quote);
  }

  const address = `${destination.name}@${destination.domain}`;
  const limits = await fetchPayRequest(destination, fetchImpl);
  let amount = input.sats ?? addressAmount(balance, limits);
  if (input.sats !== undefined) assertAddressAmount(input.sats, limits);
  let bolt11 = await requestAddressInvoice(destination, limits.callback, amount, fetchImpl);
  let quote = await price(bolt11);
  if (quote.giveSats > balance && input.sats !== undefined) {
    const most = maxInvoiceSats(balance);
    throw new LightningSendError(
      `This costs ${fmt(quote.giveSats)} with the ${fmt(quote.feeSats)} Lightning fee, and the wallet holds ${fmt(balance)}.${
        most === null ? "" : ` You can send up to ${fmt(most)}.`
      }`
    );
  }
  if (quote.giveSats > balance) {
    // The fee was above the estimate: ask once more for that much less.
    amount -= quote.giveSats - balance;
    if (amount < Math.max(limits.minSats, LN_MIN_SATS)) {
      throw new LightningSendError("The balance is too small to send over Lightning");
    }
    bolt11 = await requestAddressInvoice(destination, limits.callback, amount, fetchImpl);
    quote = await price(bolt11);
    if (quote.giveSats > balance) {
      throw new LightningSendError("The Lightning fee changed while preparing. Try again.");
    }
  }
  return done(bolt11, address, quote);
}
