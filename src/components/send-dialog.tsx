"use client";

import { useState } from "react";
import { ArrowUpFromLine, ClipboardPaste } from "lucide-react";
import {
  Alert,
  AlertDescription,
  Badge,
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
  FieldError,
  FieldGroup,
  FieldLabel,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  toast,
} from "@tkstudio/design-system";

import { useSendPayment } from "@/hooks/wallet";
import { normalizeScanned, parseDestination } from "@/lib/ark/payment-uri";

const TYPE_LABELS = {
  ark: "Arkade (off-chain)",
  bip21: "BIP21",
  onchain: "Bitcoin on-chain",
} as const;

export function SendDialog() {
  const [open, setOpen] = useState(false);
  const [destination, setDestination] = useState("");
  const [amount, setAmount] = useState("");
  const send = useSendPayment();

  const parsed = destination.trim() ? parseDestination(destination) : null;
  const unrecognized = !parsed && !!destination.trim();
  const sats = parsed?.amount ?? (amount ? Number(amount) : 0);
  const canSend = !!parsed && Number.isSafeInteger(sats) && sats > 0 && !send.isPending;
  // Only an address with no Arkade part leaves Arkade (a slower collaborative exit).
  const leavesArkade = !!parsed && !parsed.arkAddress;

  async function submit() {
    if (!canSend) return;
    await send.mutateAsync({ destination: destination.trim(), amount: sats });
    toast.success("Sent");
    setOpen(false);
    setDestination("");
    setAmount("");
  }

  async function paste() {
    try {
      setDestination(normalizeScanned(await navigator.clipboard.readText()));
    } catch {
      toast.error("Clipboard access was denied: paste the address into the field instead.");
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" action="muted">
          <ArrowUpFromLine />
          Send
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Send Bitcoin</DialogTitle>
          <DialogDescription>
            To an Arkade or a Bitcoin address, from your own wallet.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-6"
          onSubmit={(e) => {
            e.preventDefault();
            void submit().catch(() => {});
          }}
        >
          <FieldGroup>
            <Field invalid={unrecognized}>
              <div className="flex items-center justify-between gap-2">
                <FieldLabel>Destination</FieldLabel>
                {parsed && (
                  <Badge variant="soft" action="primary">
                    {TYPE_LABELS[parsed.type]}
                  </Badge>
                )}
              </div>
              <InputGroup>
                <InputGroupInput
                  mono
                  placeholder="tark1… or tb1… or a BIP21 URI"
                  value={destination}
                  onChange={(e) => setDestination(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
                <InputGroupAddon>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    action="muted"
                    onClick={() => void paste()}
                  >
                    <ClipboardPaste />
                    Paste
                  </Button>
                </InputGroupAddon>
              </InputGroup>
              {unrecognized && <FieldError>Address not recognized.</FieldError>}
            </Field>

            {parsed && !parsed.amount && (
              <Field>
                <FieldLabel>Amount</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    type="number"
                    inputMode="numeric"
                    placeholder="e.g. 10000"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    min={1}
                    className="tabular-nums"
                  />
                  <InputGroupAddon>sats</InputGroupAddon>
                </InputGroup>
              </Field>
            )}
            {parsed?.amount && (
              <FieldDescription>
                Amount from the URI:{" "}
                <strong className="text-foreground tabular-nums">
                  {parsed.amount.toLocaleString("en-US")} sats
                </strong>
              </FieldDescription>
            )}
          </FieldGroup>

          {leavesArkade && (
            <Alert action="muted">
              <AlertDescription>
                On-chain address: the funds leave Arkade through a collaborative exit settled in the
                next batch, so it takes longer than an Arkade send.
              </AlertDescription>
            </Alert>
          )}
          {send.error && (
            <Alert action="negative">
              <AlertDescription>{send.error.message}</AlertDescription>
            </Alert>
          )}

          <DialogFooter>
            <Button
              type="submit"
              size="lg"
              className="w-full"
              loading={send.isPending}
              disabled={!canSend}
            >
              Send
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
