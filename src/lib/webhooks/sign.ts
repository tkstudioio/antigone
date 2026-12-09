// Webhook signatures and the merchant-side verification helper (docs/merchant/webhooks.md).
//
// NO server-only import and few dependencies: `verifyPaymentEvent` is the helper merchants copy.
// It never trusts the gateway: after the HMAC (which only proves the gateway sent it), it
// recomputes the payment's `paymentRef` and contract address from the event's own fields, so the
// gateway cannot claim that the money paid for one order settled another.
import { createHmac, timingSafeEqual } from "node:crypto";
import { hex } from "@scure/base";
import { getOperatorInfo } from "@/lib/ark/operator";
import { deriveContract, type DeriveOperator } from "@/lib/contract/derive";
import type { PaymentParams } from "@/lib/contract/params";
import { computePaymentRef } from "@/lib/contract/payment-ref";

/** The header that carries the signature. */
export const SIGNATURE_HEADER = "x-gateway-signature";

export const PAYMENT_EVENT_TYPES = [
  "payment.paid",
  "payment.disputed",
  "payment.released",
  "payment.refunded",
  "payment.resolved",
  "payment.expired",
] as const;

export type PaymentEventType = (typeof PAYMENT_EVENT_TYPES)[number];

/** The JSON body of every webhook. */
export type PaymentEvent = {
  /** `evt_` + 32 hex: the same on every retry, so the merchant can deduplicate. */
  id: string;
  type: PaymentEventType;
  /** ISO-8601, when the status changed. */
  createdAt: string;
  data: {
    paymentId: string;
    reference: string | null;
    /** 32-byte hex, an input of `paymentRef`. */
    nonce: string;
    /** The payment's status after the change. */
    status: string;
    amount: number;
    fee: number;
    /** Sats of the payment's coin, or null before one was seen. */
    paidAmount: number | null;
    flags: string[];
    /** Null only for a checkout that expired before the buyer registered (no contract). */
    contractAddress: string | null;
    /** The contract's frozen constructor parameters; null when `contractAddress` is. */
    params: PaymentParams | null;
    /** The funding coin's txid, then each Arkade transaction that spent the payment's coin. */
    txids: string[];
  };
};

const hmac = (secret: string, t: number, body: string) =>
  createHmac("sha256", secret).update(`${t}.${body}`).digest();

/** `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, `${t}.${body}`)>`. */
export function signWebhook(secret: string, body: string, t: number): string {
  return `t=${t},v1=${hmac(secret, t, body).toString("hex")}`;
}

/**
 * Checks a `x-gateway-signature` header against the raw body: the HMAC in constant time, then that
 * `t` is within `toleranceSec` of `now` (replays of old deliveries are refused). Throws otherwise.
 */
export function verifyWebhookSignature(
  body: string,
  header: string,
  secret: string,
  toleranceSec = 300,
  now: Date = new Date()
): void {
  let t: number | undefined;
  const signatures: Buffer[] = [];
  for (const part of header.split(",")) {
    const [key, value = ""] = part.trim().split("=", 2);
    if (key === "t" && /^\d{1,12}$/.test(value)) t = Number(value);
    if (key === "v1" && /^[0-9a-f]{64}$/.test(value)) signatures.push(Buffer.from(value, "hex"));
  }
  if (t === undefined || signatures.length === 0) throw new Error("Malformed signature header");
  const expected = hmac(secret, t, body);
  if (!signatures.some((signature) => timingSafeEqual(signature, expected))) {
    throw new Error("Invalid signature");
  }
  if (Math.abs(Math.floor(now.getTime() / 1000) - t) > toleranceSec) {
    throw new Error("Signature timestamp outside the tolerance");
  }
}

export type VerifyPaymentEventOptions = {
  /**
   * The Arkade operator's info, fetched by the merchant from the operator itself. Default:
   * `getOperatorInfo()` (`GET <operator>/v1/info`, `NEXT_PUBLIC_ARK_OPERATOR_URL`).
   */
  operator?: DeriveOperator;
  /** When given, `data.params.merchantPk` must be this key (the merchant's own). */
  merchantPk?: string;
  now?: Date;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isSats = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function assertShape(event: unknown): asserts event is PaymentEvent {
  const fail = (what: string) => {
    throw new Error(`Malformed event: ${what}`);
  };
  if (!isObject(event) || !isObject(event.data)) return fail("not an object");
  const { data } = event;
  if (typeof event.id !== "string" || !/^evt_[0-9a-f]{32}$/.test(event.id)) fail("id");
  if (!PAYMENT_EVENT_TYPES.includes(event.type as PaymentEventType)) fail("type");
  if (typeof data.paymentId !== "string") fail("paymentId");
  if (data.reference !== null && typeof data.reference !== "string") fail("reference");
  if (typeof data.nonce !== "string" || !/^[0-9a-f]{64}$/.test(data.nonce)) fail("nonce");
  if (!isSats(data.amount) || !isSats(data.fee)) fail("amount");
  if (data.params !== null && !isObject(data.params)) fail("params");
  if (data.contractAddress !== null && typeof data.contractAddress !== "string") {
    fail("contractAddress");
  }
}

/**
 * Verifies a webhook as a merchant should: the HMAC and its timestamp
 * ({@link verifyWebhookSignature}), then — the part that does not trust the gateway —
 * `paymentRef = sha256(merchantPk ‖ paymentId ‖ len ‖ reference ‖ nonce)` from the event's own
 * fields must equal `params.paymentRef`, and `deriveContract(params, operator)` must give
 * `contractAddress`. `amount` and `fee` must be the contract's. Only `payment.expired` may come
 * without a contract (a checkout that expired before the buyer registered). Throws on any
 * mismatch; returns the parsed event. Async: deriving the address goes through the Arkade SDK.
 *
 * The merchant still checks the event against its own order (amount, reference) and its payout
 * address (`params.merchantScript`), and reads the coin from the indexer before shipping.
 */
export async function verifyPaymentEvent(
  body: string,
  header: string,
  secret: string,
  toleranceSec = 300,
  options: VerifyPaymentEventOptions = {}
): Promise<PaymentEvent> {
  verifyWebhookSignature(body, header, secret, toleranceSec, options.now);
  const event: unknown = JSON.parse(body);
  assertShape(event);
  const { data } = event;

  if (data.params === null || data.contractAddress === null) {
    if (event.type === "payment.expired" && data.params === null && data.contractAddress === null) {
      return event;
    }
    throw new Error("The event has no contract to verify");
  }
  const params = data.params;
  if (params.amount !== data.amount) throw new Error("amount differs from the contract's");
  if (params.fee !== data.fee) throw new Error("fee differs from the contract's");
  if (options.merchantPk !== undefined && params.merchantPk !== options.merchantPk) {
    throw new Error("merchantPk is not this merchant's key");
  }

  let paymentRef: string;
  try {
    paymentRef = computePaymentRef({
      merchantPk: params.merchantPk,
      paymentId: data.paymentId,
      reference: data.reference ?? undefined,
      nonce: hex.decode(data.nonce),
    });
  } catch {
    throw new Error("paymentRef cannot be computed from the event");
  }
  if (paymentRef !== params.paymentRef) {
    throw new Error("paymentRef does not bind this payment (merchant, id, reference, nonce)");
  }

  const operator = options.operator ?? (await getOperatorInfo());
  let address: string;
  try {
    address = (await deriveContract(params, operator)).address;
  } catch {
    throw new Error("The contract address cannot be derived from params");
  }
  if (address !== data.contractAddress) {
    throw new Error("contractAddress is not the address params derive to");
  }
  return event;
}
