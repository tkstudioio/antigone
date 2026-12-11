"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { useSession } from "next-auth/react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { useMerchantKey } from "@/hooks/accounts";
import { VerdictNotRecordedError, useSubmitVerdict, useVerdictPreview } from "@/hooks/admin";
import type { AdminDisputeDetail } from "@/lib/backend/query-admin-disputes";
import { CONTRACT_DUST } from "@/lib/contract/fee";
import { computeVerdictSplit } from "@/lib/verdict";
import { formatPrice } from "@/lib/utils";

const LABEL = { merchant: "Merchant", buyer: "Buyer", fee: "Gateway fee" } as const;

/**
 * The arbiter picks how much of a disputed coin the buyer gets and signs it. Nothing is trusted
 * from the gateway: the confirmation shows the outputs of a spend this browser built from
 * re-derived parameters and a coin it read from the operator (`useVerdictPreview`).
 */
export function AdminVerdictForm({ dispute }: { dispute: AdminDisputeDetail }) {
  const { coinValue, amount, fee } = dispute;
  const max = Math.max((coinValue ?? 0) - fee, 0);
  const [buyerAmount, setBuyerAmount] = useState(0);
  const [open, setOpen] = useState(false);
  const key = useMerchantKey();
  const { data: session } = useSession();
  const submit = useSubmitVerdict(dispute.id);
  const preview = useVerdictPreview({ dispute, buyerAmount, enabled: open });

  let split: ReturnType<typeof computeVerdictSplit> | null = null;
  let error: string | null = null;
  try {
    split = computeVerdictSplit({
      value: coinValue ?? 0,
      fee,
      dust: CONTRACT_DUST,
      buyerAmount,
      amount,
    });
  } catch (e) {
    error = e instanceof Error ? e.message : "Invalid split";
  }

  const locked = key === null;
  const mismatch = !locked && !!session && session.user.pubkey !== key.pubkey;
  const notRecorded = submit.error instanceof VerdictNotRecordedError ? submit.error : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Verdict</CardTitle>
        <CardDescription>
          Choose how much of the coin the buyer gets; the merchant gets the rest after the gateway
          fee.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Field data-invalid={error !== null}>
          <FieldLabel htmlFor="verdict-buyer">Buyer amount (sats)</FieldLabel>
          <Slider
            aria-label="Buyer amount"
            min={0}
            max={max}
            step={1}
            value={[Math.min(buyerAmount, max)]}
            onValueChange={([v]) => setBuyerAmount(v)}
          />
          <Input
            id="verdict-buyer"
            type="number"
            min={0}
            max={max}
            step={1}
            value={buyerAmount}
            aria-invalid={error !== null}
            onChange={(e) => setBuyerAmount(e.target.value === "" ? 0 : Number(e.target.value))}
          />
          <FieldDescription>0 to {formatPrice(max)} (coin value minus the fee).</FieldDescription>
          {error && <FieldError>{error}</FieldError>}
        </Field>
        <dl className="grid gap-1 text-sm sm:grid-cols-[12rem_1fr]">
          <dt className="text-muted-foreground">Merchant</dt>
          <dd>{split ? formatPrice(split.merchant) : "—"}</dd>
          <dt className="text-muted-foreground">Buyer</dt>
          <dd>{split ? formatPrice(split.buyer) : "—"}</dd>
          <dt className="text-muted-foreground">Gateway fee</dt>
          <dd>{formatPrice(fee)}</dd>
        </dl>

        {locked && (
          <Alert action="muted">
            <AlertTitle>Unlock your key to sign</AlertTitle>
            <AlertDescription>
              The verdict is signed in this browser with the arbiter key.
            </AlertDescription>
          </Alert>
        )}
        {mismatch && (
          <Alert action="negative">
            <AlertTitle>Identity mismatch</AlertTitle>
            <AlertDescription>
              The unlocked key is not the signed-in account&apos;s. Unlock the right account or sign
              out.
            </AlertDescription>
          </Alert>
        )}
        {notRecorded && (
          <Alert action="negative">
            <AlertTitle>The verdict is on the operator but not recorded</AlertTitle>
            <AlertDescription className="space-y-2">
              <p className="font-mono text-xs break-all">{notRecorded.txid}</p>
              <p>{notRecorded.message}</p>
              <Button
                size="sm"
                disabled={submit.isPending}
                onClick={() => submit.mutate({ dispute, buyerAmount, txid: notRecorded.txid })}
              >
                {submit.isPending && <Loader2 className="animate-spin" />}
                Retry recording
              </Button>
            </AlertDescription>
          </Alert>
        )}

        <Button
          disabled={locked || mismatch || split === null || submit.isPending}
          onClick={() => setOpen(true)}
        >
          Sign verdict
        </Button>

        <AlertDialog open={open} onOpenChange={(next) => !submit.isPending && setOpen(next)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Sign this verdict?</AlertDialogTitle>
              <AlertDialogDescription asChild>
                <div className="space-y-2">
                  {preview.isPending && <p>Verifying the contract and reading the coin…</p>}
                  {preview.isError && (
                    <p className="text-destructive">
                      {preview.error instanceof Error ? preview.error.message : "Could not verify"}.
                      Nothing was signed.
                    </p>
                  )}
                  {preview.data && (
                    <>
                      <p>
                        The contract was re-derived in this browser and the coin read from the
                        operator. The coin is split exactly like this, and this cannot be undone:
                      </p>
                      <ul className="space-y-1">
                        {preview.data.payouts.map((p, i) => (
                          <li key={i} className="flex justify-between">
                            <span>{LABEL[p.to]}</span>
                            <span className="font-medium">{formatPrice(p.amount)}</span>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={submit.isPending}>Cancel</AlertDialogCancel>
              <Button
                disabled={!preview.data || submit.isPending}
                onClick={() =>
                  submit.mutate(
                    { dispute, buyerAmount, previewed: preview.data?.payouts },
                    { onSuccess: () => setOpen(false), onError: () => setOpen(false) }
                  )
                }
              >
                {submit.isPending && <Loader2 className="animate-spin" />}
                Sign and send
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  );
}
