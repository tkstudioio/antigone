"use client";

import { useState } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
} from "@tkstudio/design-system";
import { Undo2 } from "lucide-react";

import { DetailList, DetailRow } from "@/components/common/detail-row";
import { useRefundCoin } from "@/hooks/payments";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { formatPrice } from "@/lib/utils";

/**
 * Refund one coin to the buyer. Disabled without a verified contract. The spend is built in this
 * browser from the verified parameters and the coin as the Arkade indexer reports it when you
 * confirm: the contract pays the whole coin to the buyer's refund script and nowhere else.
 */
export function RefundDialog({
  paymentId,
  verified,
  outpoint,
  lastSeenValue,
  refundAddress,
}: {
  paymentId: string;
  verified: VerifiedPayment | null;
  outpoint: string;
  /** The coin's value as the gateway last saw it (the refund is the coin's value now). */
  lastSeenValue: number | null;
  refundAddress: string | null;
}) {
  const [open, setOpen] = useState(false);
  const refund = useRefundCoin(paymentId);

  return (
    <AlertDialog open={open} onOpenChange={(next) => !refund.isPending && setOpen(next)}>
      <AlertDialogTrigger asChild>
        <Button size="sm" variant="outline" action="negative" disabled={!verified}>
          <Undo2 />
          Refund
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Refund this coin to the buyer?</AlertDialogTitle>
          <AlertDialogDescription>
            The whole coin goes back to the buyer&apos;s refund address, with no fee. This cannot be
            undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="rounded-md border border-border bg-muted p-3">
          <DetailList className="divide-transparent">
            <DetailRow label="Amount (last seen)">
              <span className="tabular-nums">
                {lastSeenValue === null ? "—" : formatPrice(lastSeenValue)}
              </span>
            </DetailRow>
            <DetailRow label="To the buyer" mono>
              {refundAddress ?? "—"}
            </DetailRow>
            <DetailRow label="Coin" mono>
              {outpoint}
            </DetailRow>
          </DetailList>
        </div>
        <AlertDialogFooter className="flex-col-reverse sm:flex-row">
          <AlertDialogCancel asChild>
            <Button variant="outline" action="muted" disabled={refund.isPending}>
              Cancel
            </Button>
          </AlertDialogCancel>
          <Button
            action="negative"
            loading={refund.isPending}
            disabled={!verified}
            onClick={() =>
              verified && refund.mutate({ verified, outpoint }, { onSuccess: () => setOpen(false) })
            }
          >
            Sign and refund
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
