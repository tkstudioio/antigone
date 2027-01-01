// Where the buyer wants refunds, chosen before the contract is made (docs/checkout.md, "The refund address"):
// reading what was typed, asking a Lightning address for its Arkade address, and the buyer's own signature
// as the proof of the choice on another device.
import { isOnOperator } from "@/lib/ark/address";
import type { OperatorInfo } from "@/lib/ark/operator";
import { normalizeScanned, parseDestination } from "@/lib/ark/payment-uri";
import { verifySignedAction, type SignedActionRecord } from "@/lib/auth/verify-signed-action";
import {
  lnurlPayUrl,
  parseLightningDestination,
  parsePayRequest,
  invoiceRequestUrl,
} from "@/lib/lightning/send";
import { registerBuyerSchema } from "@/validators/payments";

/** What an attempt registers. Without `address` refunds go to the receipt key's own wallet. */
export type RefundDestination = {
  /** The buyer's own Arkade address: the contract refunds to it. */
  address?: string;
  /** A Lightning address with no Arkade address behind it: only kept in this browser, to fill in later. */
  lightning?: string;
};

type LightningAddress = { name: string; domain: string };

export type RefundInput =
  | { kind: "empty" }
  | { kind: "invalid"; message: string }
  | { kind: "arkade"; address: string }
  | ({ kind: "lightning"; address: string } & LightningAddress);

/** Reads what the buyer typed: an Arkade address (or a request that holds one) or a Lightning address. */
export function parseRefundInput(
  text: string,
  operator: Pick<OperatorInfo, "signerPubkey" | "network">,
  lightningEnabled: boolean
): RefundInput {
  if (!text.trim()) return { kind: "empty" };
  const arkade = parseDestination(normalizeScanned(text))?.arkAddress;
  if (arkade) {
    return isOnOperator(arkade, operator.signerPubkey, operator.network)
      ? { kind: "arkade", address: arkade }
      : { kind: "invalid", message: "This Arkade address is not valid on this network." };
  }
  const lightning = lightningEnabled ? parseLightningDestination(text) : null;
  if (lightning?.kind === "address") {
    const { name, domain } = lightning;
    return { kind: "lightning", address: `${name}@${domain}`, name, domain };
  }
  if (lightning) {
    return {
      kind: "invalid",
      message: "An invoice cannot receive a refund later. Enter an address instead.",
    };
  }
  return {
    kind: "invalid",
    message: lightningEnabled
      ? "Enter an Arkade address (tark1… or ark1…) or a Lightning address (name@domain)."
      : "Enter an Arkade address (tark1… or ark1…).",
  };
}

/** A provider that does not answer must not hold up the payment. */
const LOOKUP_TIMEOUT_MS = 5_000;

/**
 * The Arkade address a Lightning address publishes, or null: none, not on this operator, or the provider could
 * not be asked. Asks with the smallest amount, so the provider does not learn the price. An answer with
 * `verify` is an address made for this one request, watched only for a while: a refund may come weeks later,
 * so it is not used.
 */
export async function lookUpArkadeAddress(
  lightning: LightningAddress,
  operator: Pick<OperatorInfo, "signerPubkey" | "network">,
  fetchImpl: typeof fetch = fetch
): Promise<string | null> {
  const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
  const getJson = async (url: string): Promise<Record<string, unknown>> => {
    const response = await fetchImpl(url, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return ((await response.json()) ?? {}) as Record<string, unknown>;
  };
  try {
    const request = await getJson(lnurlPayUrl(lightning));
    const { callback, minSats } = parsePayRequest(request);
    const options = Array.isArray(request.paymentOptions) ? request.paymentOptions : [];
    if (!options.some((option) => (option as { id?: unknown } | null)?.id === "arkade")) {
      return null;
    }
    const url = new URL(invoiceRequestUrl(callback, minSats));
    url.searchParams.set("paymentOption", "arkade");
    const answer = await getJson(url.toString());
    const address = answer.paymentDestination;
    if (answer.status === "ERROR" || answer.paymentOption !== "arkade") return null;
    if (answer.verify !== undefined || answer.verifyBatch !== undefined) return null;
    return typeof address === "string" &&
      isOnOperator(address, operator.signerPubkey, operator.network)
      ? address
      : null;
  } catch {
    return null;
  }
}

/**
 * The refund address in the buyer's signed registration of this payment, or null when `action` is not one.
 * On a device that holds only the receipt code this, and not the gateway's word, says where refunds go: each
 * key registers one address only.
 */
export function signedRefundAddress(
  action: SignedActionRecord | null | undefined,
  paymentId: string,
  buyerPubkey: string,
  audience?: string
): string | null {
  const result = verifySignedAction(
    action,
    { pubkey: buyerPubkey, path: `/api/pay/${paymentId}/contract`, audience },
    registerBuyerSchema
  );
  return result.ok && result.body.pubkey.toLowerCase() === buyerPubkey.toLowerCase()
    ? result.body.buyerRefundAddress
    : null;
}
