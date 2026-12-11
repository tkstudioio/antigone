"use client";

import { useState } from "react";
import { ArrowUpFromLine, CircleAlert, ClipboardPaste, Info, Loader2 } from "lucide-react";
import { toast } from "react-toastify";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group";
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
        <Button variant="outline" action="muted" className="flex-1 font-semibold">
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
        <div className="space-y-6">
          <FieldGroup className="gap-6">
            <Field>
              <div className="flex items-center justify-between gap-2">
                <FieldLabel htmlFor="send-destination">Destination</FieldLabel>
                {parsed ? (
                  <Badge className="text-xs" action="primary" variant="solid">
                    {TYPE_LABELS[parsed.type]}
                  </Badge>
                ) : destination.trim() ? (
                  <Badge className="text-xs" action="negative" variant="solid">
                    Address not recognized
                  </Badge>
                ) : null}
              </div>
              <InputGroup>
                <InputGroupInput
                  id="send-destination"
                  placeholder="tark1… or tb1… or a BIP21 URI"
                  value={destination}
                  onChange={(e) => setDestination(e.target.value)}
                  aria-invalid={!parsed && !!destination.trim()}
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono text-xs"
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupButton size="sm" onClick={paste}>
                    <ClipboardPaste />
                    Paste
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
            </Field>

            {parsed && !parsed.amount && (
              <Field>
                <FieldLabel htmlFor="send-amount">Amount</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    id="send-amount"
                    type="number"
                    inputMode="numeric"
                    placeholder="e.g. 10000"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    min={1}
                    className="tabular-nums"
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupText>sats</InputGroupText>
                  </InputGroupAddon>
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
              <Info />
              <AlertDescription>
                On-chain address: the funds leave Arkade through a collaborative exit settled in the
                next batch, so it takes longer than an Arkade send.
              </AlertDescription>
            </Alert>
          )}
          {send.error && (
            <Alert action="negative">
              <CircleAlert />
              <AlertDescription>{send.error.message}</AlertDescription>
            </Alert>
          )}

          <Button
            size="lg"
            className="w-full font-semibold"
            onClick={() => void submit().catch(() => {})}
            disabled={!canSend}
          >
            {send.isPending && <Loader2 className="animate-spin" />}
            {send.isPending ? "Sending…" : "Send"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
