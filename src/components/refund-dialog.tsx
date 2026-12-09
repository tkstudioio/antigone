"use client";

import { useState } from "react";
import { Loader2, Undo2 } from "lucide-react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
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
          <AlertDialogDescription asChild>
            <div className="space-y-2">
              <p>
                The whole coin
                {lastSeenValue === null ? "" : ` (last seen: ${formatPrice(lastSeenValue)})`} goes
                back to the buyer&apos;s refund address, with no fee. This cannot be undone.
              </p>
              {refundAddress && <p className="font-mono text-xs break-all">{refundAddress}</p>}
              <p className="font-mono text-xs break-all text-muted-foreground">{outpoint}</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={refund.isPending}>Cancel</AlertDialogCancel>
          <Button
            action="negative"
            disabled={!verified || refund.isPending}
            onClick={() =>
              verified && refund.mutate({ verified, outpoint }, { onSuccess: () => setOpen(false) })
            }
          >
            {refund.isPending && <Loader2 className="animate-spin" />}
            Sign and refund
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
