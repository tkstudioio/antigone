import "server-only";

import { db } from "@/db";
import { CheckoutConflictError, CheckoutNotFoundError } from "@/lib/backend/mutations-checkout";
import type { DisputeInput } from "@/validators/payments";

/**
 * Store the buyer's reason for a dispute (`POST /api/pay/[id]/dispute`, signer `payment-buyer`).
 * The dispute itself is the buyer's `dispute` Arkade transaction, already submitted by the browser;
 * the status moves only when the watcher sees it (`paid` → `disputed`), so this never touches it.
 *
 * Compare-and-set: only the first reason is kept (`disputeActionId` null), only for a payment the
 * sync still shows as `paid` or already `disputed`, or unpaid with a coin (the contract lets the
 * buyer dispute an underpaid one), and only before `claimAt`. `action` is the
 * request's `SignedAction` (its stored body holds the reason and txid: the evidence).
 */
export async function storeDispute(
  paymentId: string,
  body: DisputeInput,
  action: { id: number },
  now = new Date()
): Promise<void> {
  // The reason is encrypted for the payment's merchant.
  const payment = await db.payment.findUnique({
    where: { id: paymentId },
    select: { merchantPubkey: true },
  });
  if (!payment) throw new CheckoutNotFoundError();
  const { count } = await db.payment.updateMany({
    where: {
      id: paymentId,
      merchantPubkey: payment.merchantPubkey,
      disputeActionId: null,
      OR: [
        { status: { in: ["paid", "disputed"] } },
        { status: { in: ["awaiting_payment", "expired"] }, coinOutpoint: { not: null } },
      ],
      claimAt: { gt: now },
    },
    data: { disputeReason: body.reason, disputeActionId: action.id },
  });
  if (count > 0) return;

  const row = await db.payment.findUnique({
    where: { id: paymentId },
    select: { status: true, disputeActionId: true, claimAt: true },
  });
  if (row?.disputeActionId !== null && row?.disputeActionId !== undefined) {
    throw new CheckoutConflictError("A reason for this dispute was already sent");
  }
  if (row?.claimAt && row.claimAt.getTime() <= now.getTime()) {
    throw new CheckoutConflictError("The dispute window has ended");
  }
  throw new CheckoutConflictError("Only a paid payment can be disputed");
}

/**
 * Store the arbiter's verdict record (`POST /api/admin/disputes/[id]/verdict`, signer `admin`).
 * The verdict itself is the `arbitrate` Arkade transaction, already submitted by the admin's
 * browser; the status moves only when the watcher sees it (`disputed` → `resolved`), so this
 * never touches it. Only a payment the sync already shows as `disputed` is accepted (the admin UI
 * asks `/sync` first); only the first verdict is kept, and only before `arbitrateBy`.
 * `action` is the request's `SignedAction` (its stored body holds buyerAmount and txid).
 */
export async function storeVerdict(
  paymentId: string,
  action: { id: number },
  now = new Date()
): Promise<void> {
  const { count } = await db.payment.updateMany({
    where: { id: paymentId, verdictActionId: null, status: "disputed", arbitrateBy: { gt: now } },
    data: { verdictActionId: action.id },
  });
  if (count > 0) return;

  const row = await db.payment.findUnique({
    where: { id: paymentId },
    select: { status: true, verdictActionId: true, arbitrateBy: true },
  });
  if (!row) throw new CheckoutNotFoundError();
  if (row.verdictActionId !== null) {
    throw new CheckoutConflictError("A verdict for this dispute was already recorded");
  }
  if (row.status !== "disputed") {
    throw new CheckoutConflictError("Only a disputed payment can receive a verdict");
  }
  throw new CheckoutConflictError("The arbitration deadline has passed");
}
