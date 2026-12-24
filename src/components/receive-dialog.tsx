"use client";

import { useState } from "react";
import { ArrowDownLeft, CloudOff, Share2 } from "lucide-react";
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Field,
  FieldDescription,
  FieldLabel,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Muted,
  SegmentedControl,
  SegmentedControlItem,
  Typography,
} from "@tkstudio/design-system";

import { CopyButton } from "@/components/common/copy-button";
import { SHEET_DIALOG } from "@/components/common/ticket";
import { ReceiveLightning } from "@/components/receive-lightning";
import { ReceiveQr } from "@/components/receive-qr";
import { WalletSuccess } from "@/components/wallet-success";
import { useWalletTransactions } from "@/hooks/wallet";
import { useCreateLightningInvoice } from "@/hooks/wallet-lightning";
import { LIGHTNING_ENABLED } from "@/lib/lightning/config";
import { activityTxid, shortenAddress } from "@/lib/wallet/activity";
import { RECEIVE_MODE_LABELS, receiveValue, type ReceiveMode } from "@/lib/wallet/receive-uri";
import { formatPrice } from "@/lib/utils";
import { useWalletStore } from "@/stores/wallet";

const MODE_HINTS: Record<ReceiveMode | "lightning", string> = {
  any: "Works from any Bitcoin or Arkade wallet.",
  instant: "From an Arkade wallet: arrives in seconds.",
  bitcoin: "From any Bitcoin wallet: arrives after network confirmation.",
  lightning: "From any Lightning wallet: arrives in seconds.",
};
/** Lightning needs an invoice for an amount, so it is not one of the address modes. */
type Mode = ReceiveMode | "lightning";
const MODES: { value: Mode; label: string }[] = [
  ...(Object.keys(RECEIVE_MODE_LABELS) as ReceiveMode[]).map((value) => ({
    value,
    label: RECEIVE_MODE_LABELS[value],
  })),
  ...(LIGHTNING_ENABLED ? [{ value: "lightning" as const, label: "Lightning" }] : []),
];
const MODE_FIELD_LABELS: Record<ReceiveMode, string> = {
  any: "Payment request",
  instant: "Arkade address",
  bitcoin: "Bitcoin address",
};

/**
 * Receive: one QR that any wallet can pay, copy and (where the browser has it) Share; an optional
 * amount updates the QR; Instant / Bitcoin network narrow it to one address; Lightning makes an
 * invoice instead (with the feature on). While open it watches
 * the history and replaces the QR with "Received …" the moment funds arrive.
 */
export function ReceiveDialog({
  children,
  onViewTransaction,
}: {
  /** Custom trigger (rendered as the dialog trigger); defaults to the Receive button. */
  children?: React.ReactNode;
  /** Opens the received transaction in the activity list. */
  onViewTransaction?: (txid: string) => void;
}) {
  const addresses = useWalletStore((s) => s.addresses);
  const txs = useWalletTransactions();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>("any");
  const [amount, setAmount] = useState("");
  const invoice = useCreateLightningInvoice();
  // The transactions already in the history when the dialog opened: anything new and received is
  // the payment being waited for.
  const [baseline, setBaseline] = useState<ReadonlySet<string>>(new Set());

  function onOpenChange(next: boolean) {
    if (next) {
      setBaseline(new Set((txs.data ?? []).map((tx) => activityTxid(tx) ?? "")));
    } else {
      setAmount("");
      setMode("any");
      // The invoice stays payable: the wallet page lists it while it is open.
      invoice.reset();
    }
    setOpen(next);
  }

  const arrived = open
    ? txs.data?.find(
        (tx) => (tx.type as string) === "RECEIVED" && !baseline.has(activityTxid(tx) ?? "")
      )
    : undefined;

  const sats = amount ? Number(amount) : undefined;
  const validSats = sats !== undefined && Number.isSafeInteger(sats) && sats > 0 ? sats : undefined;
  const value = addresses && mode !== "lightning" ? receiveValue(mode, addresses, validSats) : null;
  const shownSats = mode === "lightning" ? invoice.data?.sats : validSats;
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  const modes = (
    <div className="flex flex-col items-center gap-1.5">
      <SegmentedControl
        aria-label="Where the money comes from"
        value={mode}
        onValueChange={(v) => setMode(v as Mode)}
      >
        {MODES.map(({ value, label }) => (
          <SegmentedControlItem key={value} value={value}>
            {label}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <Muted className="text-xs">{MODE_HINTS[mode]}</Muted>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        {children ?? (
          <Button size="lg">
            <ArrowDownLeft />
            Receive
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className={SHEET_DIALOG}>
        {arrived ? (
          <>
            <WalletSuccess title="Received" amount={Math.abs(arrived.amount)}>
              {!arrived.settled && (
                <Muted>Incoming · confirming. It is yours; it just needs a confirmation.</Muted>
              )}
            </WalletSuccess>
            <DialogFooter className="sm:flex-col">
              {onViewTransaction && (
                <Button
                  variant="outline"
                  action="muted"
                  onClick={() => {
                    const id = activityTxid(arrived);
                    setOpen(false);
                    if (id) onViewTransaction(id);
                  }}
                >
                  View transaction
                </Button>
              )}
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader className="items-center pt-2 text-center">
              <DialogTitle>Receive Bitcoin</DialogTitle>
              {shownSats && (
                <Typography variant="figure" className="text-4xl">
                  {formatPrice(shownSats)}
                </Typography>
              )}
              {mode === "lightning" && !invoice.data ? (
                <DialogDescription>Create an invoice for an exact amount.</DialogDescription>
              ) : (
                <DialogDescription className="flex items-center gap-2">
                  <span
                    aria-hidden
                    className="size-2 rounded-full bg-primary-text motion-safe:animate-pulse"
                  />
                  Waiting for the money…
                </DialogDescription>
              )}
            </DialogHeader>

            {mode === "lightning" ? (
              <div className="flex flex-col gap-5">
                {modes}
                <ReceiveLightning amount={amount} onAmount={setAmount} invoice={invoice} />
              </div>
            ) : !value ? (
              <Alert action="negative" icon={<CloudOff />}>
                <AlertDescription>
                  Your addresses are not ready: the Arkade operator is unreachable. Try again in a
                  moment.
                </AlertDescription>
              </Alert>
            ) : (
              <div className="flex flex-col gap-5">
                <ReceiveQr value={value} title="QR code to receive Bitcoin" />

                {modes}

                <div className="flex flex-col items-center gap-3">
                  <div className="flex flex-wrap justify-center gap-2">
                    {canShare && (
                      <Button
                        size="sm"
                        variant="outline"
                        action="muted"
                        onClick={() => void navigator.share({ text: value }).catch(() => {})}
                      >
                        <Share2 />
                        Share
                      </Button>
                    )}
                    <CopyButton
                      showLabel
                      value={value}
                      label={`Copy ${MODE_FIELD_LABELS[mode].toLowerCase()}`}
                      className="border border-border"
                    />
                  </div>
                  <Muted className="font-mono text-xs" title={value}>
                    {shortenAddress(value, 18, 10)}
                  </Muted>
                </div>

                <Field>
                  <FieldLabel>Amount (optional)</FieldLabel>
                  <InputGroup>
                    <InputGroupInput
                      type="number"
                      inputMode="numeric"
                      min={1}
                      placeholder="Any amount"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      className="tabular-nums"
                    />
                    <InputGroupAddon>sats</InputGroupAddon>
                  </InputGroup>
                  <FieldDescription>
                    Added to the QR so the payer does not type it.
                  </FieldDescription>
                </Field>
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
