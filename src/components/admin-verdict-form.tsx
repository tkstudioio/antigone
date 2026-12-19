"use client";

import { useState } from "react";
import { useSession } from "next-auth/react";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Spinner,
  AlertTitle,
} from "@tkstudio/design-system";

import { useMerchantKey } from "@/hooks/accounts";
import { VerdictNotRecordedError, useSubmitVerdict, useVerdictPreview } from "@/hooks/admin";
import type { AdminDisputeDetail } from "@/lib/backend/query-admin-disputes";
import { CONTRACT_DUST } from "@/lib/contract/fee";
import { computeVerdictSplit } from "@/lib/verdict";
import { formatPrice } from "@/lib/utils";

const LABEL = { merchant: "Merchant", buyer: "Buyer", fee: "Gateway fee" } as const;

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-md border border-border bg-muted/40 p-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="font-sans-semibold text-heading tabular-nums">{value}</span>
    </div>
  );
}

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
      <CardContent className="flex flex-col gap-4">
        <Field invalid={error !== null}>
          <FieldLabel>Buyer amount</FieldLabel>
          <input
            type="range"
            aria-label="Buyer amount"
            min={0}
            max={max}
            step={1}
            value={Math.min(buyerAmount, max)}
            onChange={(e) => setBuyerAmount(Number(e.target.value))}
            className="h-6 w-full cursor-pointer accent-primary"
          />
          <InputGroup>
            <InputGroupInput
              type="number"
              min={0}
              max={max}
              step={1}
              value={buyerAmount}
              className="tabular-nums"
              onChange={(e) => setBuyerAmount(e.target.value === "" ? 0 : Number(e.target.value))}
            />
            <InputGroupAddon>sats</InputGroupAddon>
          </InputGroup>
          <FieldDescription>0 to {formatPrice(max)} (coin value minus the fee).</FieldDescription>
          {error && <FieldError>{error}</FieldError>}
        </Field>

        <dl className="grid grid-cols-3 gap-3" aria-label="Resulting split">
          <Stat label="Merchant" value={split ? formatPrice(split.merchant) : "—"} />
          <Stat label="Buyer" value={split ? formatPrice(split.buyer) : "—"} />
          <Stat label="Gateway fee" value={formatPrice(fee)} />
        </dl>

        {locked && (
          <Alert action="warning">
            <AlertTitle>Unlock your key to sign</AlertTitle>
            <AlertDescription>
              The verdict is signed in this browser with the arbiter key. Enter your passphrase when
              asked.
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
            <AlertDescription>
              <div className="flex flex-col gap-2">
                <p className="font-mono text-xs break-all">{notRecorded.txid}</p>
                <p>{notRecorded.message}</p>
                <Button
                  size="sm"
                  className="self-start"
                  loading={submit.isPending}
                  onClick={() => submit.mutate({ dispute, buyerAmount, txid: notRecorded.txid })}
                >
                  Retry recording
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        )}

        <Button
          className="self-start"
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
                <div className="flex flex-col gap-3">
                  {preview.isPending && (
                    <p className="flex items-center gap-2">
                      <Spinner size="sm" label="Verifying" />
                      Verifying the contract and reading the coin…
                    </p>
                  )}
                  {preview.isError && (
                    <Alert action="negative">
                      <AlertTitle>Not verified: nothing was signed</AlertTitle>
                      <AlertDescription>
                        {preview.error instanceof Error
                          ? preview.error.message
                          : "Could not verify"}
                      </AlertDescription>
                    </Alert>
                  )}
                  {preview.data && (
                    <>
                      <p>
                        The contract was re-derived in this browser and the coin read from the
                        operator. The coin is split exactly like this, and this cannot be undone:
                      </p>
                      <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                        {preview.data.payouts.map((p, i) => (
                          <li key={i} className="flex justify-between gap-3 px-3 py-2">
                            <span>{LABEL[p.to]}</span>
                            <span className="font-sans-medium text-foreground tabular-nums">
                              {formatPrice(p.amount)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel asChild>
                <Button variant="outline" action="muted" disabled={submit.isPending}>
                  Cancel
                </Button>
              </AlertDialogCancel>
              <Button
                loading={submit.isPending}
                disabled={!preview.data}
                onClick={() =>
                  submit.mutate(
                    { dispute, buyerAmount, previewed: preview.data?.payouts },
                    { onSuccess: () => setOpen(false), onError: () => setOpen(false) }
                  )
                }
              >
                Sign and send
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  );
}
