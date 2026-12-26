// The move of the received sats from the buyer wallet to the contract. No `@arkade-os/swap` here.
import type { Wallet } from "@arkade-os/sdk";

import type { CheckoutView } from "@/lib/backend/query-checkout";
import { receiptCoins } from "@/lib/contract/coins";
import { readOpenCoins } from "@/lib/contract/spend";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { forwardAmount, forwardRefusal, type ForwardRefusal } from "@/lib/lightning/guards";
import { withLock } from "@/lib/lightning/lock";
import { readForward, writeForward } from "@/lib/lightning/store";

export type ForwardResult =
  { kind: "sent"; txid: string } | { kind: "refused"; reason: ForwardRefusal | "insufficient" };

/**
 * Sends the payment from the buyer wallet to `verified.address` (derived in this browser, never a
 * server string). `view` must be freshly fetched. One forward at a time per payment, across tabs
 * where the browser has Web Locks.
 */
export async function forwardToContract({
  wallet,
  paymentId,
  verified,
  view,
  nowSec,
  dust,
  readCoins = readOpenCoins,
}: {
  wallet: Pick<Wallet, "getBalance" | "send">;
  paymentId: string;
  verified: VerifiedPayment;
  view: Pick<CheckoutView, "status" | "contract" | "paidAmount">;
  nowSec: number;
  dust: number;
  readCoins?: typeof readOpenCoins;
}): Promise<ForwardResult> {
  const run = async (): Promise<ForwardResult> => {
    const alreadyForwarded = readForward(paymentId) !== null;
    if (alreadyForwarded) return { kind: "refused", reason: "already-forwarded" };
    const coins = await readCoins(verified.derived.script);
    const reason = forwardRefusal({
      status: view.status,
      hasContract: view.contract !== null,
      paidAmount: view.paidAmount,
      claimAtSec: verified.params.claimAt,
      nowSec,
      fundedAtContract: receiptCoins(coins, verified.params, null).funded.length > 0,
      alreadyForwarded,
    });
    if (reason) return { kind: "refused", reason };
    const { available } = await wallet.getBalance();
    const amount = forwardAmount({ amount: verified.params.amount, balance: available, dust });
    if (amount === null) return { kind: "refused", reason: "insufficient" };
    const txid = await wallet.send({ address: verified.address, amount });
    writeForward(paymentId, { txid, at: Date.now() });
    return { kind: "sent", txid };
  };
  return withLock(`ln-forward:${paymentId}`, run);
}
