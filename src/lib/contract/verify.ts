import { hex } from "@scure/base";
import { z } from "zod";
import { addressToScript, isOnOperator } from "@/lib/ark/address";
import type { OperatorInfo } from "@/lib/ark/operator";
import { samePubkey, type SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { verifyFeeSettings } from "@/lib/fee-address";
import {
  verifyMerchantSettings,
  verifyPayoutAction,
  type MerchantSettings,
} from "@/lib/merchant/settings";
import { refundsToBuyerKey } from "@/lib/refund-wallet";
import { deriveContract, type DerivedContract } from "./derive";
import { computeFee, computeMaxRenewFee } from "./fee";
import { BATCH_LIFETIME_SEC, validatePaymentParams, type PaymentParams } from "./params";
import { computePaymentRef } from "./payment-ref";
import { TIMING_BOUNDS, timingViolations, type GatewayTiming } from "./timing";
import { CURRENT_VERSION, findContractVersion, type ContractVersion } from "./versions";

// NO server-only import: this is the buyer's browser checking the contract the server built. Every
// value is compared with evidence the server cannot forge (signatures, the browser's own pin, key
// and operator info) and the address is re-derived here. A mismatch blocks the payment.

export type { GatewayTiming };

/**
 * How far `claimAt` may sit from "registration time + dispute window": clock skew between the
 * browser and the server plus the request's round trip.
 */
export const CLAIM_AT_TOLERANCE_SEC = 600;

const sats = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const text = z.string().max(200);
/** Unix seconds a `Date` can hold, so no page fails to print a date. */
const unixSeconds = sats.max(8_640_000_000_000);

/**
 * Whether a contract's `claimAt` is one a registration at `anchorSec` (or before) can have: at most the
 * longest dispute window this app accepts later. Without it a gateway colluding with a buyer could
 * keep the merchant from ever claiming (`claimAt` ten years away). Independent of the test switch:
 * test windows are only shorter.
 */
export function claimAtWithinBound(claimAt: number, anchorSec: number): boolean {
  return claimAt <= anchorSec + TIMING_BOUNDS.disputeWindowSec.max + CLAIM_AT_TOLERANCE_SEC;
}

/** Shape check of the parameters the server returned (values are checked afterwards). */
export const paymentParamsSchema = z.object({
  amount: sats,
  fee: sats,
  merchantPk: text,
  buyerPk: text,
  arbiterPk: text,
  merchantScript: text,
  buyerRefundScript: text,
  feeScript: text,
  claimAt: unixSeconds,
  arbitrateBy: unixSeconds,
  renewalWindow: sats,
  maxRenewFee: sats,
  paymentRef: text,
}) satisfies z.ZodType<PaymentParams>;

export type VerifyPaymentInput = {
  /** What the server returned as the contract parameters (untrusted, shape-checked here). */
  params: unknown;
  /** The contract address the server returned. */
  address: string;
  /**
   * The contract version the payment pinned (`contractVersionOf`, 64 hex), as the server reports
   * it. Only a LABEL: the artifacts come from this app's registry (`versions.ts`), so an unknown
   * version is blocked and a wrong one fails the `address` check. Omitted: the current version.
   */
  contractVersion?: string | null;
  paymentId: string;
  reference: string | null;
  /** 32-byte hex, the payment's nonce (`paymentRef` input). */
  nonce: string;
  /**
   * Origin of the gateway the signed settings must have been made for. Omitted: this gateway
   * (`currentAudience`, the page's own origin in a browser).
   */
  audience?: string;
  /** The merchant's signed payout settings (`PUT /api/merchant/settings`). */
  merchantSettingsAction: SignedActionRecord | null;
  /** The arbiter's signed fee settings (`PUT /api/admin/settings`). */
  feeAddressAction: SignedActionRecord | null;
  /**
   * The arbiter key THIS browser trusts (the TOFU pin, see `trustedArbiter`), never the key the
   * server reports. Null when there is none (pin mismatch or no storage): nothing about the arbiter
   * or the fee can then be verified.
   */
  arbiterPin: string | null;
  /** The operator's info as this browser fetched it from the operator itself. */
  operator: OperatorInfo;
  /** The gateway's published timing. */
  gateway: GatewayTiming;
  expected: {
    /** The amount the checkout shows the buyer. */
    /** Null where the gateway reports none: the contract's never equals it. */
    amount: number | null;
    /** The merchant this checkout shows (its name and key). */
    merchantPk: string;
    /** The key this browser generated. */
    buyerPk: string;
    /** The refund address this browser registered (entered by the buyer, or derived from the buyer key's own wallet). */
    buyerRefundAddress: string;
    /**
     * The refund must also be the buyer key's own wallet address on this operator (checkouts
     * that make the key from a receipt code enter no refund address).
     */
    refundToBuyerKey?: boolean;
    /** Unix seconds when this browser registered its key (stored with the key). */
    registeredAt: number;
  };
};

export type VerifiedPayment = {
  ok: true;
  params: PaymentParams;
  address: string;
  derived: DerivedContract;
  /** The contract version the payment runs on: the artifacts every spend of it is built with. */
  version: ContractVersion;
  /** From the merchant's signed payout body. */
  displayName: string;
  /** From the arbiter's signed fee body. */
  feeBps: number;
};

export type VerifyPaymentResult = VerifiedPayment | { ok: false; mismatches: string[] };

/** What each mismatch name means, for the blocking error the buyer sees. */
export const MISMATCH_LABELS: Record<string, string> = {
  params: "The contract parameters are malformed",
  amount: "The amount differs from the one shown",
  fee: "The fee is not the arbiter-signed percentage",
  amountNet: "The merchant's share is below the operator's dust",
  maxRenewFee: "The renewal fee cap is not the standard one",
  renewalWindow: "The renewal window is not the gateway's",
  claimAt: "The dispute window is not the gateway's",
  timing: "The protection, review or refresh period is outside the limits this app accepts",
  arbitrateBy: "The arbitration deadline is not the gateway's",
  merchantPk: "The merchant key is not this checkout's merchant",
  merchantScript: "The payout does not go to the merchant's signed payout address",
  buyerPk: "The buyer key is not the one this browser generated",
  buyerRefundScript: "The refund does not go to the address you entered",
  arbiterPk: "The arbiter is not the one this browser trusts",
  arbiterParty: "The arbiter is also a party of this payment",
  feeScript: "The fee does not go to the arbiter-signed fee address",
  paymentRef: "The payment reference does not bind this payment",
  operator: "The address is not on the Arkade operator this browser talks to",
  operatorDust: "The Arkade operator's dust limit is above the contract's (330 sats)",
  address: "The address does not match the contract parameters",
  contractVersion: "The payment runs on a contract version this app does not know",
  // Not a contract mismatch: the check of a priced payment's rate (`checkRate`).
  rate: "The exchange rate could not be verified",
};

/** The same key in either parity: signatures and contract keys are x-only (BIP340). */
const sameXOnly = (a: string, b: string) =>
  a.toLowerCase().slice(-64) === b.toLowerCase().slice(-64);

/** Same `0[23]…` key, case-insensitively. */
const sameKey = (a: string, b: string) => samePubkey(a, b);

function scriptOf(address: string): string | null {
  try {
    return addressToScript(address);
  } catch {
    return null;
  }
}

/** Whether `paymentRef` is the hash of this very payment (merchant, id, reference, nonce). */
function bindsPayment(
  params: PaymentParams,
  payment: { paymentId: string; reference: string | null; nonce: string }
): boolean {
  try {
    return (
      /^[0-9a-f]{64}$/.test(payment.nonce) &&
      params.paymentRef ===
        computePaymentRef({
          merchantPk: params.merchantPk,
          paymentId: payment.paymentId,
          reference: payment.reference ?? undefined,
          nonce: hex.decode(payment.nonce),
        })
    );
  } catch {
    return false;
  }
}

/** The checks both parties run; the merchant's payout evidence and `claimAt` rule differ. */
type CommonInput = Omit<VerifyPaymentInput, "merchantSettingsAction" | "expected"> & {
  expected: Omit<VerifyPaymentInput["expected"], "registeredAt">;
};

type Rules = {
  /** The signed payout body that pays `params.merchantScript`, or null when none verifies. */
  payout: (params: PaymentParams) => MerchantSettings | null;
  claimAt: (params: PaymentParams) => boolean;
};

/**
 * Re-derive the payment's contract and check every parameter against independent evidence (spec
 * 7.3 step 4). Returns every mismatch by name; `ok` only when there is none. Never throws.
 */
export async function verifyPaymentContract(
  input: VerifyPaymentInput
): Promise<VerifyPaymentResult> {
  return verifyTerms(input, {
    payout: (params) => {
      const payout = verifyPayoutAction(
        input.merchantSettingsAction,
        params.merchantPk,
        input.audience
      );
      return payout.ok ? payout.body : null;
    },
    // Anchored on this browser's own registration time.
    claimAt: (params) =>
      Math.abs(params.claimAt - (input.expected.registeredAt + input.gateway.disputeWindowSec)) <=
      CLAIM_AT_TOLERANCE_SEC,
  });
}

export type VerifyMerchantInput = CommonInput & {
  /**
   * The merchant's signed settings changes (`PUT /api/merchant/settings`), newest first: the
   * contract may pay any payout address the merchant ever signed (it may have changed since).
   */
  payoutActions: SignedActionRecord[];
  /**
   * Unix seconds the contract existed at the latest: when its coin first reached the network, once
   * known; default this browser's clock. `claimAt` may not be further than the longest window after it.
   */
  knownAtSec?: number;
  expected: CommonInput["expected"] & {
    /** The dispute deadline the dashboard shows (unix seconds). */
    claimAt: number;
  };
};

/**
 * The merchant dashboard's check of a payment's contract. `expected.merchantPk` MUST be the key
 * held in this browser (`useMerchantKey`), never the session pubkey: the payout must be signed by
 * it. The buyer side (`buyerPk`, refund address) and `claimAt` can only be compared with what the
 * server shows, which makes the shown values the contract's; `claimAt` is also bounded
 * (`claimAtWithinBound`, mismatch `timing`). Never throws.
 */
export async function verifyMerchantPayment(
  input: VerifyMerchantInput
): Promise<VerifyPaymentResult> {
  const result = await verifyTerms(input, {
    payout: (params) => {
      for (const record of input.payoutActions) {
        const signed = verifyMerchantSettings(record, input.expected.merchantPk, input.audience);
        if (signed.ok && scriptOf(signed.body.payoutAddress) === params.merchantScript) {
          return signed.body;
        }
      }
      return null;
    },
    claimAt: (params) => params.claimAt === input.expected.claimAt,
  });
  const parsed = paymentParamsSchema.safeParse(input.params);
  const knownAt = input.knownAtSec ?? Math.floor(Date.now() / 1000);
  if (!parsed.success || claimAtWithinBound(parsed.data.claimAt, knownAt)) return result;
  const others = result.ok ? [] : result.mismatches.filter((m) => m !== "timing");
  return { ok: false, mismatches: [...others, "timing"] };
}

async function verifyTerms(input: CommonInput, rules: Rules): Promise<VerifyPaymentResult> {
  const parsed = paymentParamsSchema.safeParse(input.params);
  if (!parsed.success) return { ok: false, mismatches: ["params"] };
  const params: PaymentParams = parsed.data;
  const { operator, gateway, expected } = input;
  const bad = new Set<string>();
  const check = (name: string, ok: boolean) => {
    if (!ok) bad.add(name);
  };

  // The contract does not bound its own parameters: the same rules the server ran, with the dust
  // this browser read from the operator.
  for (const name of validatePaymentParams(params, {
    dust: operator.dust,
    batchLifetimeSec: BATCH_LIFETIME_SEC,
  })) {
    bad.add(name);
  }

  // What the buyer agreed to and what this browser generated (for the merchant: what it is shown,
  // and its own key).
  check("amount", params.amount === expected.amount);
  check("buyerPk", sameKey(params.buyerPk, expected.buyerPk));
  check(
    "buyerRefundScript",
    params.buyerRefundScript === scriptOf(expected.buyerRefundAddress) &&
      (!expected.refundToBuyerKey || refundsToBuyerKey(params, operator))
  );
  check("merchantPk", sameKey(params.merchantPk, expected.merchantPk));

  // The merchant's payout: a body signed by the merchant's key, on this operator's key, whose
  // script is the contract's merchantScript.
  const payout = rules.payout(params);
  check(
    "merchantScript",
    payout !== null &&
      isOnOperator(payout.payoutAddress, operator.signerPubkey, operator.network) &&
      scriptOf(payout.payoutAddress) === params.merchantScript
  );

  // The arbiter is the key pinned in this browser; the fee settings must be signed by that key.
  const pin = input.arbiterPin;
  check("arbiterPk", pin !== null && sameKey(params.arbiterPk, pin));
  // Who judges a dispute must not be a side of it.
  check(
    "arbiterParty",
    pin === null || (!sameXOnly(params.merchantPk, pin) && !sameXOnly(params.buyerPk, pin))
  );
  const fee = pin === null ? null : verifyFeeSettings(input.feeAddressAction, pin, input.audience);
  check(
    "feeScript",
    fee !== null &&
      fee.ok &&
      isOnOperator(fee.body.feeAddress, operator.signerPubkey, operator.network) &&
      scriptOf(fee.body.feeAddress) === params.feeScript
  );
  let feeOk = false;
  if (fee?.ok) {
    try {
      feeOk = params.fee === computeFee(params.amount, fee.body.feeBps, operator.dust);
    } catch {
      feeOk = false;
    }
  }
  check("fee", feeOk);
  check("maxRenewFee", params.maxRenewFee === computeMaxRenewFee(params.amount));

  // Timing: the gateway's published values.
  check("renewalWindow", params.renewalWindow === gateway.renewalWindowSec);
  check("claimAt", rules.claimAt(params));
  check("arbitrateBy", params.arbitrateBy === params.claimAt + gateway.arbitrationSec);
  // ...which are only the gateway's word: this app's own bounds decide what it accepts.
  check(
    "timing",
    timingViolations({
      disputeWindowSec: gateway.disputeWindowSec,
      payWindowSec: gateway.payWindowSec,
      arbitrationSec: params.arbitrateBy - params.claimAt,
      renewalWindowSec: params.renewalWindow,
    }).length === 0
  );

  // The reference binds the contract to this payment (merchant, id, reference, nonce).
  check("paymentRef", bindsPayment(params, input));

  // The address: on this browser's operator, and exactly what the parameters derive to.
  check("operator", isOnOperator(input.address, operator.signerPubkey, operator.network));
  const version =
    input.contractVersion === undefined
      ? CURRENT_VERSION
      : findContractVersion(input.contractVersion);
  check("contractVersion", version !== null);
  let derived: DerivedContract | null = null;
  if (version) {
    try {
      derived = await deriveContract(params, operator, version);
    } catch {
      derived = null;
    }
    check("address", derived !== null && derived.address === input.address);
  }

  if (bad.size > 0 || !derived || !version || !payout || !fee?.ok) {
    return { ok: false, mismatches: [...bad] };
  }
  return {
    ok: true,
    params,
    address: derived.address,
    derived,
    version,
    displayName: payout.displayName,
    feeBps: fee.body.feeBps,
  };
}

export type VerifyArbiterInput = {
  /** The stored parameters the gateway returned (untrusted, shape-checked here). */
  params: unknown;
  /** The contract address the gateway returned. */
  address: string;
  /** The contract version the payment pinned (a label; see `VerifyPaymentInput`). */
  contractVersion?: string | null;
  /** The payment the page is about: `paymentRef` must bind the contract to it. */
  paymentId: string;
  reference: string | null;
  nonce: string;
  /** The arbiter key held in THIS browser (derived from the unlocked private key). */
  arbiterPubkey: string;
  /** The operator's info as this browser fetched it from the operator itself. */
  operator: Pick<OperatorInfo, "signerPubkey" | "emulatorPubkey" | "exitDelay" | "network">;
  /** The amount and fee the dispute page shows. */
  expected: { amount: number | null; fee: number | null };
};

export type VerifiedDispute = {
  ok: true;
  params: PaymentParams;
  derived: DerivedContract;
  version: ContractVersion;
};

/**
 * What the arbiter can check on its own before signing a verdict: the parameters are well formed,
 * name this browser's arbiter key and the amount and fee the page shows, bind THIS payment
 * (`paymentRef`, so another payment's contract cannot be passed off as this one's), and re-derive to
 * the gateway's address. The payees (merchant, buyer refund, fee) cannot be checked against buyer
 * or merchant evidence here; the caller proves they are the real on-chain contract by finding the
 * coin at the derived disputed script (`readPaymentCoins`). Never throws.
 */
export async function verifyDisputeForArbiter(
  input: VerifyArbiterInput
): Promise<VerifiedDispute | { ok: false; mismatches: string[] }> {
  const shape = paymentParamsSchema.safeParse(input.params);
  if (!shape.success) return { ok: false, mismatches: ["params"] };
  const params = shape.data;
  const mismatches: string[] = [];
  if (!sameKey(params.arbiterPk, input.arbiterPubkey)) mismatches.push("arbiterPk");
  if (params.amount !== input.expected.amount) mismatches.push("amount");
  if (params.fee !== input.expected.fee) mismatches.push("fee");
  if (!bindsPayment(params, input)) mismatches.push("paymentRef");
  const version =
    input.contractVersion === undefined
      ? CURRENT_VERSION
      : findContractVersion(input.contractVersion);
  if (!version) mismatches.push("contractVersion");
  let derived: DerivedContract | null = null;
  if (version) {
    try {
      derived = await deriveContract(params, input.operator, version);
    } catch {
      mismatches.push("params");
    }
    if (derived && derived.address !== input.address) mismatches.push("address");
  }
  if (mismatches.length > 0 || !derived || !version) return { ok: false, mismatches };
  return { ok: true, params, derived, version };
}
