"use client";

import { useState } from "react";
import { ArrowDownToLine, CheckCircle2, CloudOff, Share2 } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import {
  Alert,
  AlertDescription,
  Amount,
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
} from "@tkstudio/design-system";

import { CopyButton } from "@/components/common/copy-button";
import { useWalletTransactions } from "@/hooks/wallet";
import { activityTxid } from "@/lib/wallet/activity";
import { RECEIVE_MODE_LABELS, receiveValue, type ReceiveMode } from "@/lib/wallet/receive-uri";
import { formatPrice } from "@/lib/utils";
import { useWalletStore } from "@/stores/wallet";

const MODE_HINTS: Record<ReceiveMode, string> = {
  any: "Works from any Bitcoin or Arkade wallet.",
  instant: "From an Arkade wallet: arrives in seconds.",
  bitcoin: "From any Bitcoin wallet: arrives after network confirmation.",
};
const MODE_FIELD_LABELS: Record<ReceiveMode, string> = {
  any: "Payment request",
  instant: "Arkade address",
  bitcoin: "Bitcoin address",
};

/**
 * Receive: one QR that any wallet can pay, copy and (where the browser has it) Share; an optional
 * amount updates the QR; Instant / Bitcoin network narrow it to one address. While open it watches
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
  const [mode, setMode] = useState<ReceiveMode>("any");
  const [amount, setAmount] = useState("");
  // The transactions already in the history when the dialog opened: anything new and received is
  // the payment being waited for.
  const [baseline, setBaseline] = useState<ReadonlySet<string>>(new Set());

  function onOpenChange(next: boolean) {
    if (next) {
      setBaseline(new Set((txs.data ?? []).map((tx) => activityTxid(tx) ?? "")));
    } else {
      setAmount("");
      setMode("any");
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
  const value = addresses ? receiveValue(mode, addresses, validSats) : null;
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        {children ?? (
          <Button action="positive">
            <ArrowDownToLine />
            Receive
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-md">
        {arrived ? (
          <>
            <DialogHeader>
              <DialogTitle className="sr-only">Received</DialogTitle>
              <DialogDescription className="sr-only">Funds arrived.</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col items-center gap-3 py-6 text-center" role="status">
              <span
                aria-hidden
                className="flex size-12 items-center justify-center rounded-full bg-positive/10 text-positive-text [&_svg]:size-6"
              >
                <CheckCircle2 />
              </span>
              <p className="text-sm text-muted-foreground">Received</p>
              <Amount>{formatPrice(Math.abs(arrived.amount))}</Amount>
              {!arrived.settled && (
                <Muted>Incoming · confirming. It is yours; it just needs a confirmation.</Muted>
              )}
            </div>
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
            <DialogHeader>
              <DialogTitle>Receive Bitcoin</DialogTitle>
              <DialogDescription>Scan this from any wallet, or share it.</DialogDescription>
            </DialogHeader>

            {!value ? (
              <Alert action="negative" icon={<CloudOff />}>
                <AlertDescription>
                  Your addresses are not ready: the Arkade operator is unreachable. Try again in a
                  moment.
                </AlertDescription>
              </Alert>
            ) : (
              <div className="flex flex-col gap-5">
                {/* Dark on light with a quiet zone, so it scans in both themes. */}
                <div className="mx-auto w-full max-w-60 rounded-lg border border-border bg-white p-4">
                  <QRCodeSVG
                    value={value}
                    size={256}
                    level="M"
                    marginSize={0}
                    bgColor="#ffffff"
                    fgColor="#000000"
                    title="QR code to receive Bitcoin"
                    className="block h-auto w-full"
                  />
                </div>

                <div className="flex flex-col items-center gap-1.5">
                  <SegmentedControl
                    aria-label="Where the money comes from"
                    value={mode}
                    onValueChange={(v) => setMode(v as ReceiveMode)}
                  >
                    {(Object.keys(RECEIVE_MODE_LABELS) as ReceiveMode[]).map((m) => (
                      <SegmentedControlItem key={m} value={m}>
                        {RECEIVE_MODE_LABELS[m]}
                      </SegmentedControlItem>
                    ))}
                  </SegmentedControl>
                  <Muted className="text-xs">{MODE_HINTS[mode]}</Muted>
                </div>

                <Field>
                  <FieldLabel>{MODE_FIELD_LABELS[mode]}</FieldLabel>
                  <InputGroup>
                    <InputGroupInput readOnly mono value={value} />
                    <InputGroupAddon>
                      <CopyButton
                        showLabel
                        value={value}
                        label={`Copy ${MODE_FIELD_LABELS[mode].toLowerCase()}`}
                      />
                    </InputGroupAddon>
                  </InputGroup>
                </Field>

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

                {canShare && (
                  <Button
                    variant="outline"
                    action="muted"
                    onClick={() => void navigator.share({ text: value }).catch(() => {})}
                  >
                    <Share2 />
                    Share
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
