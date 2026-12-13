import { addressToScript, arkadeAddressForPubkey } from "@/lib/ark/address";
import type { OperatorInfo } from "@/lib/ark/operator";
import type { PaymentParams } from "@/lib/contract/params";

/** The Arkade address the key `pubkey` controls on this operator (its wallet address). */
export function walletAddressForKey(pubkey: string, operator: OperatorInfo): string {
  return arkadeAddressForPubkey(
    pubkey,
    { signerPubkey: operator.signerPubkey, unilateralExitDelay: BigInt(operator.exitDelay) },
    operator.network
  );
}

/**
 * True when the contract refunds to the buyer key's own wallet address on this operator: the
 * refund script is exactly `addressToScript(walletAddressForKey(buyerPk))`.
 */
export function refundsToBuyerKey(params: PaymentParams, operator: OperatorInfo): boolean {
  return (
    params.buyerRefundScript === addressToScript(walletAddressForKey(params.buyerPk, operator))
  );
}
