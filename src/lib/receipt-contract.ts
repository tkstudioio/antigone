import { isSwapped } from "@/lib/checkout-key";
import type { ContractBackup } from "@/lib/contract-backup";
import type { VerifiedPayment } from "@/lib/contract/verify";
import type { PaymentStatus, SeenCoin } from "@/lib/payment-status";

/**
 * Which contract the buyer's page works with. `payable`: the one the gateway shows, verified, and the
 * only one a QR may be built from. `active`: the one the buyer's actions and the search for the money
 * run on: the contract this browser verified and kept whenever there is one, so nothing the gateway
 * shows later (another contract, none, a failing check, an error) takes the buyer's money out of
 * sight.
 */
export function receiptContract(input: {
  pinned: { contract: ContractBackup } | null;
  /** The pinned contract rebuilt from this browser's record; null while (or if) it is not. */
  stored: VerifiedPayment | null;
  /** The contract in the gateway's answer; undefined without an answer. */
  shown: { address: string } | null | undefined;
  verified: VerifiedPayment | null;
}): { swapped: boolean; payable: VerifiedPayment | null; active: VerifiedPayment | null } {
  const swapped = input.shown !== undefined && isSwapped(input.pinned, input.shown);
  const payable = swapped ? null : input.verified;
  return { swapped, payable, active: input.stored ?? payable };
}

/**
 * Whether the dispute chat shows: the gateway holds a reason, or the payment is under review by its
 * status or by the coin this browser found (the reason may never have reached the gateway).
 */
export function showsDisputeChat(input: {
  disputeOpened: boolean;
  status: PaymentStatus;
  coin: SeenCoin | null;
}): boolean {
  return input.disputeOpened || input.status === "disputed" || input.coin?.at === "disputed";
}
