"use client";

import { useState } from "react";
import { match } from "ts-pattern";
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
  RadioGroup,
  RadioGroupItem,
  Spinner,
  AlertTitle,
} from "@tkstudio/design-system";

import { useMerchantKey } from "@/hooks/accounts";
import { VerdictNotRecordedError, useSubmitVerdict, useVerdictPreview } from "@/hooks/admin";
import type { AdminDisputeDetail } from "@/lib/backend/query-admin-disputes";
import type { PaymentParams } from "@/lib/contract/params";
import { CONTRACT_DUST } from "@/lib/contract/fee";
import { computeVerdictSplit } from "@/lib/verdict";
import { cn, formatPrice } from "@/lib/utils";

const LABEL = { merchant: "Merchant", buyer: "Buyer", fee: "Gateway fee" } as const;

type Preset = "refund" | "merchant" | "split" | "custom";

const PRESETS: { value: Preset; title: string }[] = [
  { value: "refund", title: "Refund buyer in full" },
  { value: "merchant", title: "Pay merchant in full" },
  { value: "split", title: "Split 50-50" },
  { value: "custom", title: "Choose an amount" },
];

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-md border border-border bg-muted/40 p-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="font-sans-semibold text-heading tabular-nums">{value}</span>
    </div>
  );
}

/**
 * The arbiter decides how much of a disputed coin the buyer gets and signs it. No side is
 * preselected: the review button stays disabled until a preset (or an amount) is chosen. Nothing is
 * trusted from the gateway: the choices are computed from the verified `params` and the value of the
 * coin this browser read from the operator (null: not there, nothing can be signed), and the
 * confirmation shows the outputs of a spend it built from them again (`useVerdictPreview`).
 */
export function AdminVerdictForm({
  dispute,
  params,
  coinValue,
}: {
  dispute: AdminDisputeDetail;
  params: Pick<PaymentParams, "amount" | "fee">;
  coinValue: number | null;
}) {
  const { amount, fee } = params;
  const max = Math.max((coinValue ?? 0) - fee, 0);
  const [preset, setPreset] = useState<Preset | null>(null);
  const [custom, setCustom] = useState("");
  const [open, setOpen] = useState(false);
  const key = useMerchantKey();
  const { data: session } = useSession();
  const submit = useSubmitVerdict(dispute.id);

  // What the buyer gets: null until a choice is made.
  const buyerAmount: number | null = match(preset)
    .with(null, () => null)
    .with("refund", () => max)
    .with("merchant", () => 0)
    .with("split", () => Math.floor(max / 2))
    .with("custom", () => (/^\d+$/.test(custom.trim()) ? Number(custom) : null))
    .exhaustive();
  const preview = useVerdictPreview({ dispute, buyerAmount: buyerAmount ?? 0, enabled: open });

  let split: ReturnType<typeof computeVerdictSplit> | null = null;
  let error: string | null = null;
  if (buyerAmount !== null && coinValue !== null) {
    try {
      split = computeVerdictSplit({
        value: coinValue,
        fee,
        dust: CONTRACT_DUST,
        buyerAmount,
        amount,
      });
    } catch (e) {
      error = e instanceof Error ? e.message : "Invalid split";
    }
  }

  const locked = key === null;
  const mismatch = !locked && !!session && session.user.pubkey !== key.pubkey;
  const notRecorded = submit.error instanceof VerdictNotRecordedError ? submit.error : null;

  return (
    <Card id="verdict" className="scroll-mt-6">
      <CardHeader>
        <CardTitle>Verdict</CardTitle>
        <CardDescription>
          After the evidence above, decide how the coin is split. The merchant gets what is left
          after the buyer&apos;s share and the gateway fee.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <RadioGroup
          aria-label="Verdict"
          value={preset ?? ""}
          onValueChange={(v) => setPreset(v as Preset)}
        >
          {PRESETS.map((p) => (
            <label
              key={p.value}
              className={cn(
                "flex cursor-pointer items-center gap-3 rounded-lg border border-border p-3 transition-colors",
                "hover:bg-muted/50 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5"
              )}
            >
              <RadioGroupItem value={p.value} />
              <span className="font-sans-medium text-foreground">{p.title}</span>
            </label>
          ))}
        </RadioGroup>

        {preset === "custom" && (
          <Field invalid={error !== null}>
            <FieldLabel>Buyer amount</FieldLabel>
            <InputGroup>
              <InputGroupInput
                inputMode="numeric"
                value={custom}
                placeholder="0"
                className="tabular-nums"
                onChange={(e) => setCustom(e.target.value)}
              />
              <InputGroupAddon>sats</InputGroupAddon>
            </InputGroup>
            <FieldDescription>Up to {formatPrice(max)} (the coin minus the fee).</FieldDescription>
          </Field>
        )}
        {error && preset !== "custom" && (
          <Alert action="warning">
            <AlertDescription>{error}. Choose another option.</AlertDescription>
          </Alert>
        )}
        {error && preset === "custom" && <FieldError>{error}</FieldError>}

        {buyerAmount !== null && (
          <dl className="grid grid-cols-3 gap-3" aria-label="Resulting split">
            <Stat label="Merchant" value={split ? formatPrice(split.merchant) : "—"} />
            <Stat label="Buyer" value={split ? formatPrice(split.buyer) : "—"} />
            <Stat label="Gateway fee" value={formatPrice(fee)} />
          </dl>
        )}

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
                  onClick={() =>
                    submit.mutate({
                      dispute,
                      buyerAmount: notRecorded.buyerAmount,
                      txid: notRecorded.txid,
                    })
                  }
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
          Review verdict
        </Button>

        <AlertDialog open={open} onOpenChange={(next) => !submit.isPending && setOpen(next)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Send this verdict?</AlertDialogTitle>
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
                    { dispute, buyerAmount: buyerAmount ?? 0, previewed: preview.data?.payouts },
                    { onSuccess: () => setOpen(false), onError: () => setOpen(false) }
                  )
                }
              >
                Send verdict
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  );
}
