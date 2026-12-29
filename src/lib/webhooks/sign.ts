// Webhook signatures and the merchant-side verification helper (docs/merchant/webhooks.md).
//
// NO server-only import and few dependencies: `verifyPaymentEvent` is the helper merchants copy.
// The HMAC only proves the gateway sent the event, and the gateway holds the secret: a compromised
// gateway can make any event internally consistent. What it cannot forge is the MERCHANT's own
// evidence, so the helper requires it — the merchant's key and the payout scripts it accepts — and
// checks the contract against them, then recomputes `paymentRef` and the address. The arbiter key,
// the fee and the timing are set by the gateway too, so the helper also requires the merchant's
// own pins for them. None of this proves that anybody paid: `verifyPaymentCoin` (`verify-coin.ts`)
// reads the coin from the Arkade indexer, and a merchant calls it before shipping.
import { createHmac, timingSafeEqual } from "node:crypto";
import { hex } from "@scure/base";
import { getOperatorInfo, type OperatorInfo } from "@/lib/ark/operator";
import { deriveContract, type DeriveOperator } from "@/lib/contract/derive";
import { computeFee, computeMaxRenewFee } from "@/lib/contract/fee";
import {
  BATCH_LIFETIME_SEC,
  validatePaymentParams,
  type PaymentParams,
} from "@/lib/contract/params";
import { computePaymentRef } from "@/lib/contract/payment-ref";
import { timingViolations } from "@/lib/contract/timing";
import { CURRENT_VERSION, contractVersionOf, findContractVersion } from "@/lib/contract/versions";
import { checkRate } from "@/lib/rate/check";
import { CURRENCIES, type Price } from "@/lib/rate/money";
import type { Rate } from "@/lib/rate/rate";

/** The header that carries the signature. */
export const SIGNATURE_HEADER = "x-gateway-signature";

export const PAYMENT_EVENT_TYPES = [
  "payment.paid",
  "payment.disputed",
  "payment.released",
  "payment.refunded",
  "payment.resolved",
  "payment.expired",
  "payment.release_signed",
] as const;

export type PaymentEventType = (typeof PAYMENT_EVENT_TYPES)[number];

/**
 * The payment status an event carries in `data.status`. A status event carries the status it
 * announces; `payment.release_signed` is not a status change: the payment is still `paid`, the
 * buyer signed its release and the merchant must co-sign it.
 */
export function statusOfEvent(type: PaymentEventType): string {
  return type === "payment.release_signed" ? "paid" : type.slice("payment.".length);
}

/** The JSON body of every webhook. */
export type PaymentEvent = {
  /** `evt_` + 32 hex: the same on every retry, so the merchant can deduplicate. */
  id: string;
  type: PaymentEventType;
  /** ISO-8601, when the status changed. */
  createdAt: string;
  data: {
    paymentId: string;
    /**
     * 1, 2, 3, … per payment, in the order the changes happened. Deliveries can arrive out of order
     * (each event is retried on its own): ignore an event whose `sequence` is not above the highest
     * one processed for this payment. Absent in events written before it existed.
     */
    sequence?: number;
    reference: string | null;
    /** 32-byte hex, an input of `paymentRef`. */
    nonce: string;
    /** The payment's status after the change: the event type without `payment.`. */
    status: string;
    /**
     * Null only in the `payment.expired` of a payment priced in a currency whose buyer never
     * registered (no contract): it has no sats.
     */
    amount: number | null;
    fee: number | null;
    /**
     * Only on a payment priced in a currency: the price (cents) and the signed rate its sats were
     * fixed at, null before the buyer registered. A payment in sats has neither field.
     */
    price?: Price | null;
    rate?: Rate | null;
    /** Sats of the payment's coin, or null before one was seen. */
    paidAmount: number | null;
    /**
     * Sats the buyer got back when the payment is `refunded`: the whole coin for a full refund,
     * the buyer's leg for a partial one (merchant and buyer both signed). Null for every other
     * status, and absent in events sent before partial refunds existed.
     */
    refundAmount?: number | null;
    /**
     * The payment's line items (`{ name, unitPrice, quantity }`), empty when it has none, and which
     * of them a refund gave back (`{ index, amount }`, sats per line by position in `items`; a payment
     * priced in a currency has `{ index, value }`, in cents).
     * Absent in events sent before items existed. Display data: the contract knows only `amount`.
     */
    items?: { name: string; unitPrice: number; quantity: number }[];
    refundedItems?: (
      | { index: number; amount: number; value?: never }
      | { index: number; value: number; amount?: never }
    )[];
    /**
     * The watcher's flags as of the change (docs/lifecycle.md#flags). `late`: paid by a coin created
     * after the pay deadline; it is on `payment.paid` and on every later event of that payment.
     */
    flags: string[];
    /** The contract version the payment pinned ({@link contractVersionOf}), 64 hex. */
    contractVersion: string;
    /** Null only for a checkout that expired before the buyer registered (no contract). */
    contractAddress: string | null;
    /** The contract's frozen constructor parameters; null when `contractAddress` is. */
    params: PaymentParams | null;
    /** The funding coin's txid, then each Arkade transaction that spent the payment's coin. */
    txids: string[];
  };
};

export { contractVersionOf };

/** The contract version this code derives addresses with. */
export const CURRENT_CONTRACT_VERSION = CURRENT_VERSION.id;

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

/** The merchant's own evidence: required, so a copied helper cannot silently skip it. */
export type VerifyPaymentEventOptions = {
  /** The merchant's own public key (33-byte compressed hex): `params.merchantPk` must be it. */
  merchantPk: string;
  /**
   * The pkScripts (`5120…` hex) of the payout addresses the merchant set and accepts (its current
   * one, and older ones still in use): `params.merchantScript` must be one of them.
   */
  payoutScripts: readonly string[];
  /**
   * The arbiter key the merchant pinned (33-byte compressed hex; the gateway's `ADMIN_PUBKEY` as
   * the merchant recorded it once, not re-read per event): `params.arbiterPk` must be it.
   */
  arbiterPk: string;
  /**
   * The highest fee percentage the merchant accepts, basis points (0..10000):
   * `params.fee` must be at most `computeFee(amount, maxFeeBps, operator dust)`.
   */
  maxFeeBps: number;
  /**
   * The gateway's published timing (`timing` of `GET /api/public/config`, recorded by the
   * merchant): `params.renewalWindow` and `params.arbitrateBy - params.claimAt` must equal it.
   */
  timing: {
    arbitrationSec: number;
    renewalWindowSec: number;
    /** Optional: bounds how far away `params.claimAt` may be (default: 14 days). */
    disputeWindowSec?: number;
  };
  /**
   * The Arkade operator's info, fetched by the merchant from the operator itself. Default:
   * `getOperatorInfo()` (`GET <operator>/v1/info`, `NEXT_PUBLIC_ARK_OPERATOR_URL`).
   */
  operator?: DeriveOperator & Pick<OperatorInfo, "dust">;
  now?: Date;
};

const KEY = /^0[23][0-9a-f]{64}$/i;
const SCRIPT = /^5120[0-9a-f]{64}$/i;
const HEX32 = /^[0-9a-f]{64}$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isSats = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isPrice = (value: unknown): value is Price =>
  isObject(value) &&
  CURRENCIES.some((currency) => currency === value.currency) &&
  isSats(value.value) &&
  value.value > 0;
const isStringArray = (value: unknown, item = /^.+$/): value is string[] =>
  Array.isArray(value) && value.every((v) => typeof v === "string" && item.test(v));

function assertOptions(options: VerifyPaymentEventOptions | undefined) {
  if (!options || typeof options.merchantPk !== "string" || !KEY.test(options.merchantPk)) {
    throw new Error("options.merchantPk (the merchant's own key) is required");
  }
  const scripts = options.payoutScripts;
  if (!Array.isArray(scripts) || scripts.length === 0 || !isStringArray(scripts, SCRIPT)) {
    throw new Error("options.payoutScripts (the accepted payout pkScripts) is required");
  }
  if (typeof options.arbiterPk !== "string" || !KEY.test(options.arbiterPk)) {
    throw new Error("options.arbiterPk (the arbiter key the merchant pinned) is required");
  }
  if (!isSats(options.maxFeeBps) || options.maxFeeBps > 10_000) {
    throw new Error("options.maxFeeBps (the highest accepted fee, 0..10000 bps) is required");
  }
  const timing = options.timing;
  if (
    isObject(timing) &&
    timing.disputeWindowSec !== undefined &&
    !isSats(timing.disputeWindowSec)
  ) {
    throw new Error("options.timing.disputeWindowSec must be whole seconds");
  }
  if (!isObject(timing) || !isSats(timing.arbitrationSec) || !isSats(timing.renewalWindowSec)) {
    throw new Error(
      "options.timing (the gateway's arbitrationSec and renewalWindowSec) is required"
    );
  }
}

function assertShape(event: unknown): asserts event is PaymentEvent {
  const fail = (what: string) => {
    throw new Error(`Malformed event: ${what}`);
  };
  if (!isObject(event) || !isObject(event.data)) return fail("not an object");
  const { data } = event;
  if (typeof event.id !== "string" || !/^evt_[0-9a-f]{32}$/.test(event.id)) fail("id");
  if (!PAYMENT_EVENT_TYPES.includes(event.type as PaymentEventType)) fail("type");
  if (typeof event.createdAt !== "string") fail("createdAt");
  if (data.status !== statusOfEvent(event.type as PaymentEventType)) fail("status");
  if (typeof data.paymentId !== "string") fail("paymentId");
  if (data.sequence !== undefined && (!isSats(data.sequence) || data.sequence < 1)) {
    fail("sequence");
  }
  if (data.reference !== null && typeof data.reference !== "string") fail("reference");
  if (typeof data.nonce !== "string" || !HEX32.test(data.nonce)) fail("nonce");
  const priced = data.price != null;
  if (priced && !isPrice(data.price)) fail("price");
  if (data.rate != null && !priced) fail("rate");
  // A priced checkout nobody opened has no sats yet: the one event without them.
  if (
    priced &&
    event.type === "payment.expired" &&
    data.params === null &&
    data.contractAddress === null
  ) {
    if (data.amount !== null || data.fee !== null) fail("amount");
    if (data.rate != null) fail("rate");
  } else if (!isSats(data.amount) || !isSats(data.fee)) {
    fail("amount");
  }
  if (data.paidAmount !== null && !isSats(data.paidAmount)) fail("paidAmount");
  if (data.refundAmount != null && !isSats(data.refundAmount)) fail("refundAmount");
  if (!isStringArray(data.flags)) fail("flags");
  if (!isStringArray(data.txids, HEX32)) fail("txids");
  if (typeof data.contractVersion !== "string" || !HEX32.test(data.contractVersion)) {
    fail("contractVersion");
  }
  if (data.params !== null && !isObject(data.params)) fail("params");
  if (data.contractAddress !== null && typeof data.contractAddress !== "string") {
    fail("contractAddress");
  }
}

/**
 * Verifies a webhook as a merchant should. Throws on any mismatch; returns the parsed event.
 *
 * 1. The HMAC and its timestamp ({@link verifyWebhookSignature}) — proves only who sent it.
 * 2. Against the merchant's OWN evidence (required `options`): `params.merchantPk` is
 *    `options.merchantPk` and `params.merchantScript` is one of `options.payoutScripts`.
 * 3. Against the merchant's pins: `params.arbiterPk` is `options.arbiterPk`; `params.fee` is at
 *    most `computeFee(amount, options.maxFeeBps, dust)`; `maxRenewFee` is
 *    `computeMaxRenewFee(amount)`; `renewalWindow` and `arbitrateBy - claimAt` are
 *    `options.timing`'s; and `validatePaymentParams` (the contract's own rules) passes.
 * 4. Against the event itself: `amount`/`fee` are the contract's; `paymentRef = sha256(merchantPk ‖
 *    paymentId ‖ len ‖ reference ‖ nonce)` equals `params.paymentRef` (the contract is this
 *    payment's, not another order's); `contractVersion` is one this code knows, and
 *    `deriveContract(params, operator, version)` gives `contractAddress`.
 * 5. Of a payment priced in a currency (`data.price`): `data.rate` carries DIA's signatures, was
 *    fixed 1 to 14 days before `claimAt`, and converts the price to exactly `amount`.
 *
 * Only `payment.expired` may come without a contract (a checkout that expired before the buyer
 * registered). Async: deriving the address goes through the Arkade SDK. What remains for the
 * merchant: compare `reference`/`amount` (of a priced order, `price`) with its order and call `verifyPaymentCoin`
 * (`verify-coin.ts`) before shipping: a valid event is not proof that a coin exists.
 */
export async function verifyPaymentEvent(
  body: string,
  header: string,
  secret: string,
  toleranceSec: number = 300,
  options: VerifyPaymentEventOptions
): Promise<PaymentEvent> {
  assertOptions(options);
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
  const merchantPk = options.merchantPk.toLowerCase();
  const payoutScripts = options.payoutScripts.map((script) => script.toLowerCase());
  if (typeof params.merchantPk !== "string" || params.merchantPk.toLowerCase() !== merchantPk) {
    throw new Error("merchantPk is not this merchant's key");
  }
  if (!payoutScripts.includes(String(params.merchantScript).toLowerCase())) {
    throw new Error("merchantScript is not one of this merchant's payout scripts");
  }
  if (params.amount !== data.amount) throw new Error("amount differs from the contract's");
  if (params.fee !== data.fee) throw new Error("fee differs from the contract's");

  // What the gateway sets, against the merchant's pins: nothing here comes from the event.
  if (
    typeof params.arbiterPk !== "string" ||
    params.arbiterPk.toLowerCase() !== options.arbiterPk.toLowerCase()
  ) {
    throw new Error("arbiterPk is not the arbiter key this merchant pinned");
  }
  const operator = options.operator ?? (await getOperatorInfo());
  const violations = validatePaymentParams(params, {
    dust: operator.dust,
    batchLifetimeSec: BATCH_LIFETIME_SEC,
  });
  if (violations.length > 0) {
    throw new Error(`invalid payment parameters: ${violations.join(", ")}`);
  }
  if (params.fee > computeFee(params.amount, options.maxFeeBps, operator.dust)) {
    throw new Error(`fee is above ${options.maxFeeBps} bps of the amount`);
  }
  if (params.maxRenewFee !== computeMaxRenewFee(params.amount)) {
    throw new Error("maxRenewFee is not the standard renewal cap");
  }
  if (params.renewalWindow !== options.timing.renewalWindowSec) {
    throw new Error("renewalWindow is not the gateway's published renewal window");
  }
  if (params.arbitrateBy - params.claimAt !== options.timing.arbitrationSec) {
    throw new Error("arbitrateBy - claimAt is not the gateway's published arbitration window");
  }
  // The published values are the gateway's word too: this app's own bounds.
  const outside = timingViolations({
    arbitrationSec: params.arbitrateBy - params.claimAt,
    renewalWindowSec: params.renewalWindow,
  });
  if (outside.length > 0) throw new Error(`timing outside the accepted bounds: ${outside}`);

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

  // The version the payment pinned, from this verifier's own registry (never artifacts the event
  // carries): payments created before a contract change keep their contract.
  const version = findContractVersion(data.contractVersion);
  if (!version) {
    throw new Error(
      `contractVersion ${data.contractVersion} is not a contract version this verifier knows`
    );
  }
  let address: string;
  try {
    address = (await deriveContract(params, operator, version)).address;
  } catch {
    throw new Error("The contract address cannot be derived from params");
  }
  if (address !== data.contractAddress) {
    throw new Error("contractAddress is not the address params derive to");
  }
  assertClaimWindow(params.claimAt, options);
  assertRate(data.price ?? null, data.rate, params);
  return event;
}

/**
 * The sats of a priced payment are its price at DIA's signed rate, made 1 to 14 days before
 * `claimAt`. A payment in sats has nothing to check.
 */
function assertRate(price: Price | null, rate: unknown, params: PaymentParams): void {
  const check = checkRate({ price, rate, params });
  if (check.status !== "bad") return;
  throw new Error(
    check.reason === "conversion"
      ? "amount is not the price at the event's rate"
      : "rate does not verify"
  );
}

/** The longest dispute window accepted when the merchant recorded none: 14 days. */
const MAX_DISPUTE_WINDOW_SEC = 14 * 24 * 60 * 60;
/** What the gateway's clock may be ahead of the merchant's. */
const CLOCK_TOLERANCE_SEC = 600;

/**
 * `claimAt` is the buyer's registration plus the dispute window, and the registration is in the past:
 * a `claimAt` further away than one window from now would keep the merchant's money open to a dispute
 * for longer than published. There is no lower bound to check: a `claimAt` that has passed is normal
 * for a late event, and an early one pays the merchant sooner.
 */
function assertClaimWindow(claimAt: number, options: VerifyPaymentEventOptions): void {
  const windowSec = options.timing.disputeWindowSec ?? MAX_DISPUTE_WINDOW_SEC;
  const nowSec = Math.floor((options.now ?? new Date()).getTime() / 1000);
  if (!(claimAt <= nowSec + windowSec + CLOCK_TOLERANCE_SEC)) {
    throw new Error("claimAt is further away than the gateway's published dispute window");
  }
}
