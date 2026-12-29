import "server-only";

import { hex } from "@scure/base";
import { db, lenientDb } from "@/db";
import { addressToScript, isOnOperator } from "@/lib/ark/address";
import { getOperatorInfo } from "@/lib/ark/operator";
import { getAdminPubkey, isArbiterKey } from "@/lib/backend/admin-key";
import { storedPrice } from "@/lib/backend/query-payments";
import { GatewayNotConfiguredError, getSettingsRow } from "@/lib/backend/query-settings";
import { RateUnavailableError, fixRate } from "@/lib/backend/rates";
import { SIGNED_ACTION_SELECT, toSignedActionRecord } from "@/lib/backend/signed-action-record";
import { config, gatewayTiming } from "@/lib/config";
import {
  PAYMENT_TERMS_SELECT,
  PaymentAlteredError,
  assertPaymentTerms,
  paymentQuoteMac,
  sealedAmounts,
  type SealedTerms,
} from "@/lib/crypto/payment-seal";
import { readContractArtifacts } from "@/lib/contract/artifacts";
import { deriveContract } from "@/lib/contract/derive";
import { findContractVersionOfTexts } from "@/lib/contract/versions";
import { isPayableAmount } from "@/lib/contract/fee";
import { BATCH_LIFETIME_SEC, buildPaymentParams, type PaymentParams } from "@/lib/contract/params";
import { computePaymentRef, isPaymentId } from "@/lib/contract/payment-ref";
import { verifyFeeSettings } from "@/lib/fee-address";
import { verifyPayoutAction } from "@/lib/merchant/settings";
import type { Price } from "@/lib/rate/money";
import { satsForPrice, verifyRate, type Rate, type VerifiedRate } from "@/lib/rate/rate";
import { MAX_PAYMENT_AMOUNT } from "@/validators/payments";
import { createPaymentEvent } from "@/lib/webhooks/events";

/** No such payment (404). */
export class CheckoutNotFoundError extends Error {
  constructor() {
    super("Payment not found");
    this.name = "CheckoutNotFoundError";
  }
}

/** The checkout expired before a buyer registered (410). */
export class CheckoutExpiredError extends Error {
  constructor() {
    super("This checkout has expired. Ask the merchant for a new payment link.");
    this.name = "CheckoutExpiredError";
  }
}

/** The payment cannot take a buyer registration in its current state (409). */
export class CheckoutConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CheckoutConflictError";
  }
}

/** The refund address is not usable on this operator (422). */
export class InvalidRefundAddressError extends Error {
  constructor() {
    super("The refund address must be an Arkade address of this Arkade operator");
    this.name = "InvalidRefundAddressError";
  }
}

/**
 * A suspended merchant's open links take no new buyer (409, like every other link that cannot be
 * paid). Contracts already registered are untouched: they never depend on the gateway's opinion.
 */
function assertMerchantActive(merchant: { suspendedAt: Date | null }): void {
  if (merchant.suspendedAt) {
    throw new CheckoutConflictError("This merchant cannot take new payments right now");
  }
}

/** Refuses (409) a payment whose merchant, amount or order is not the one it was created with. */
function assertUnaltered(row: SealedTerms): void {
  try {
    assertPaymentTerms(row);
  } catch (error) {
    if (!(error instanceof PaymentAlteredError)) throw error;
    throw new CheckoutConflictError(`${error.message}. Ask the merchant for a new payment link.`);
  }
}

/**
 * The sats a price is worth at the rate of this very moment, and that rate. 409 when they are not sats a
 * payment can hold: above the cap of one, or too few for the contract.
 */
async function quotePrice(
  price: Price,
  feeBps: number,
  dust: number
): Promise<{ rate: Rate; amount: number }> {
  const rate = await fixRate(price.currency);
  const verified = verifyRate(rate, price.currency);
  if (!verified) throw new RateUnavailableError();
  const amount = satsOrTooMany(price, verified);
  if (amount > MAX_PAYMENT_AMOUNT || !isPayableAmount(amount, feeBps, dust)) {
    throw new CheckoutConflictError(
      "At the current exchange rate this amount cannot be paid in bitcoin. Ask the merchant for a new payment link."
    );
  }
  return { rate, amount };
}

/** `satsForPrice`, with Infinity for more sats than a number holds exactly. */
function satsOrTooMany(price: Price, rate: VerifiedRate): number {
  try {
    return satsForPrice(price, rate);
  } catch (error) {
    if (error instanceof RangeError) return Infinity;
    throw error;
  }
}

type PaymentRow = { status: string; expiresAt: Date };

/** 410 when the checkout expired (by status or by time), 409 when it is not `created`. */
function assertRegistrable(row: PaymentRow, now: Date): void {
  if (row.status === "expired") throw new CheckoutExpiredError();
  if (row.status !== "created") {
    throw new CheckoutConflictError("A buyer already started this checkout");
  }
  if (row.expiresAt.getTime() <= now.getTime()) throw new CheckoutExpiredError();
}

/**
 * Register the buyer of a `created` payment and freeze its contract (spec 7.3 steps 2–3): build
 * the parameters from the buyer's key and refund address, the merchant's SIGNED payout address
 * (its action frozen in `payoutActionId`),
 * the arbiter-signed fee settings frozen with the payment at creation (rate and fee address),
 * `ADMIN_PUBKEY` as arbiter and the gateway timing
 * (`claimAt = now + dispute window`, `arbitrateBy = claimAt + arbitration`), derive the address
 * and move the payment to `awaiting_payment`. `action` is the buyer's signed request (evidence).
 *
 * A payment priced in a currency gets its sats here: `amount`, `fee`, the rate and their seal are
 * written by that same update, and `claimAt` counts from the rate's `fixedAt`. Without a rate it throws
 * `RateUnavailableError` and writes nothing.
 *
 * The checks here only fail early: the buyer's browser re-verifies everything independently.
 * A compare-and-set on `status = created` decides concurrent registrations: one wins, the other
 * gets a 409 (Review Focus 1).
 */
export async function registerBuyer(
  paymentId: string,
  buyerPk: string,
  buyerRefundAddress: string,
  action: { id: number }
): Promise<{ params: PaymentParams; address: string; nonce: string }> {
  if (!isPaymentId(paymentId)) throw new CheckoutNotFoundError();
  const payment = await lenientDb.payment.findUnique({
    where: { id: paymentId },
    select: {
      ...PAYMENT_TERMS_SELECT,
      status: true,
      expiresAt: true,
      artifact: true,
      disputedArtifact: true,
      feeAction: { select: SIGNED_ACTION_SELECT },
      merchant: {
        select: {
          pubkey: true,
          suspendedAt: true,
          settingsActionId: true,
          settingsAction: { select: SIGNED_ACTION_SELECT },
        },
      },
    },
  });
  if (!payment) throw new CheckoutNotFoundError();
  assertUnaltered(payment);
  assertRegistrable(payment, new Date());
  assertMerchantActive(payment.merchant);
  // A payment priced in a currency has no sats until the rate below fixes them.
  const price = storedPrice(payment);
  const asked = price ? null : sealedAmounts(payment);

  // The payment pinned its contract version at creation; the buyer's browser derives with the
  // artifacts bundled in this app, so both must be the same text.
  const bundled = readContractArtifacts();
  if (
    payment.artifact !== bundled.artifact ||
    payment.disputedArtifact !== bundled.disputedArtifact
  ) {
    throw new CheckoutConflictError(
      "This payment was created for another contract version. Ask the merchant for a new payment link."
    );
  }

  const arbiterPk = getAdminPubkey();
  if (!arbiterPk) throw new GatewayNotConfiguredError("ADMIN_PUBKEY is not set");
  if (isArbiterKey(payment.merchant.pubkey)) {
    throw new CheckoutConflictError("The arbiter account cannot be a merchant");
  }
  if (isArbiterKey(buyerPk)) {
    throw new CheckoutConflictError("The arbiter account cannot be the buyer");
  }
  // The fee settings frozen at creation (spec 6): the arbiter-signed action the payment points at,
  // the very record the checkout verifies. Payments from before that column use the current one.
  const feeRecord =
    toSignedActionRecord(payment.feeAction) ?? (await getSettingsRow()).feeAddressAction;
  const fee = verifyFeeSettings(feeRecord, arbiterPk);
  if (!fee.ok || fee.body.feeBps !== payment.feeBps) {
    throw new CheckoutConflictError("The fee settings of this payment cannot be verified");
  }
  const feeAddress = fee.body.feeAddress;
  const operator = await getOperatorInfo();

  const merchantPk = payment.merchant.pubkey;
  const payout = verifyPayoutAction(
    toSignedActionRecord(payment.merchant.settingsAction),
    merchantPk
  );
  if (!payout.ok) {
    throw new CheckoutConflictError("The merchant's payout settings cannot be verified");
  }
  if (!isOnOperator(payout.body.payoutAddress, operator.signerPubkey, operator.network)) {
    throw new CheckoutConflictError("The merchant's payout address is not on this Arkade operator");
  }
  if (!isOnOperator(feeAddress, operator.signerPubkey, operator.network)) {
    throw new GatewayNotConfiguredError("the fee address is not on this Arkade operator");
  }
  if (!isOnOperator(buyerRefundAddress, operator.signerPubkey, operator.network)) {
    throw new InvalidRefundAddressError();
  }

  // Read last: a registration refused above never reaches the oracle, and `fixedAt` stays close to the write.
  const quote = price ? await quotePrice(price, payment.feeBps, operator.dust) : null;
  const amount = asked?.amount ?? quote!.amount;
  const timing = gatewayTiming();
  // One clock for the rate and the dispute window, so the two cannot disagree.
  const fixedAt = quote?.rate.fixedAt ?? Math.floor(Date.now() / 1000);
  const claimAt = fixedAt + timing.disputeWindowSec;
  const params = buildPaymentParams(
    {
      amount,
      feeBps: payment.feeBps,
      merchantPk,
      buyerPk,
      arbiterPk,
      merchantScript: addressToScript(payout.body.payoutAddress),
      buyerRefundScript: addressToScript(buyerRefundAddress),
      feeScript: addressToScript(feeAddress),
      claimAt,
      arbitrateBy: claimAt + timing.arbitrationSec,
      renewalWindow: timing.renewalWindowSec,
      paymentRef: computePaymentRef({
        merchantPk,
        paymentId,
        reference: payment.reference ?? undefined,
        nonce: hex.decode(payment.nonce),
      }),
    },
    { dust: operator.dust, batchLifetimeSec: BATCH_LIFETIME_SEC }
  );
  // The fee of a payment in sats was quoted to the merchant at creation; only a changed operator dust can
  // move it.
  if (asked && params.fee !== asked.fee) {
    throw new CheckoutConflictError(
      "The operator's dust limit changed after this payment was created. Ask the merchant for a new payment link."
    );
  }
  const derived = await deriveContract(params, operator);
  const quoted = quote && {
    amount: params.amount,
    fee: params.fee,
    rate: JSON.stringify(quote.rate),
  };

  const now = new Date();
  const { count } = await db.payment.updateMany({
    where: {
      id: paymentId,
      status: "created",
      // With the status, what lets the quote be written at all (sealed-columns.ts).
      ...(quoted && { currency: { not: null } }),
      expiresAt: { gt: now },
      // Suspended while this registration ran: refused all the same.
      merchant: { suspendedAt: null },
    },
    data: {
      status: "awaiting_payment",
      ...(quoted && { ...quoted, quoteMac: paymentQuoteMac({ id: paymentId, ...quoted }) }),
      // Until now `expiresAt` was the link's deadline (the `where` above); from here it is the
      // deadline to pay. A later coin is still accepted (`expired → paid`).
      expiresAt: new Date(now.getTime() + config.payWindowMs),
      buyerPubkey: buyerPk,
      buyerRefundAddress,
      buyerActionId: action.id,
      // The payout settings this contract pays, frozen like the fee action (checkout and receipt).
      payoutActionId: payment.merchant.settingsActionId,
      contractAddress: derived.address,
      contractParams: JSON.stringify(params),
      // What the watcher needs, derived once here and never in the tick (R3).
      disputeScript: derived.disputeScript,
      contractLeaves: JSON.stringify(derived.leaves),
      claimAt: new Date(params.claimAt * 1000),
      arbitrateBy: new Date(params.arbitrateBy * 1000),
    },
  });
  if (count === 0) {
    // Another registration (or the expiry, or a suspension) won the race: report what the row is now.
    const current = await db.payment.findUniqueOrThrow({
      where: { id: paymentId },
      select: {
        status: true,
        expiresAt: true,
        merchant: { select: { suspendedAt: true } },
      },
    });
    assertRegistrable(current, now);
    assertMerchantActive(current.merchant);
    throw new CheckoutConflictError("A buyer already started this checkout");
  }
  return { params, address: derived.address, nonce: payment.nonce };
}

/**
 * Store the buyer's one-round release (`POST /api/pay/[id]/release`, signer `payment-buyer`): the
 * release's Arkade transaction and checkpoints signed by the buyer, as JSON `{ psbt, checkpoints }`
 * in `buyerReleasePsbt`, for the merchant's browser to rebuild, compare and co-sign. Only for a
 * `paid` payment (409 otherwise); a later call replaces it (e.g. after a renewal moved the coin).
 * The server checks nothing else: it cannot move funds with it, and the merchant's browser
 * refuses anything that is not exactly the release it builds itself.
 *
 * Legacy path: only for payments on a contract version whose `release` needs the merchant too.
 * Where the buyer alone releases (`ContractVersion.buyerOnlyRelease`) there is nothing to relay,
 * so a stored release is refused (409).
 */
export async function storeBuyerRelease(
  paymentId: string,
  release: { psbt: string; checkpoints: string[] }
): Promise<void> {
  const row = await db.payment.findUnique({
    where: { id: paymentId },
    select: { artifact: true, disputedArtifact: true },
  });
  if (row && findContractVersionOfTexts(row.artifact, row.disputedArtifact)?.buyerOnlyRelease) {
    throw new CheckoutConflictError(
      "This payment's contract is released by the buyer alone: release it directly, there is nothing for the merchant to co-sign"
    );
  }
  // The merchant must co-sign before the money is theirs: `payment.release_signed` tells its server
  // (each signing, a re-sign after a renewal included), in the same transaction as the write.
  const stored = await db.$transaction(async (tx) => {
    const { count } = await tx.payment.updateMany({
      where: { id: paymentId, status: "paid" },
      data: {
        buyerReleasePsbt: JSON.stringify({ psbt: release.psbt, checkpoints: release.checkpoints }),
      },
    });
    if (count === 0) return false;
    await createPaymentEvent(tx, paymentId, "payment.release_signed", new Date());
    return true;
  });
  if (!stored) throw new CheckoutConflictError("Only a paid payment can be released");
}
