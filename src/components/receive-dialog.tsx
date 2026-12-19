"use client";

import { useState } from "react";
import { ArrowDownToLine, Check, CloudOff, Copy } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Field,
  FieldDescription,
  FieldLabel,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  SegmentedControl,
  SegmentedControlItem,
} from "@tkstudio/design-system";

import { useWalletStore } from "@/stores/wallet";

type Kind = "ark" | "onchain";

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }
  return (
    <Button
      size="sm"
      variant="ghost"
      action="muted"
      onClick={() => void copy()}
      aria-label={`Copy ${label}`}
    >
      {copied ? <Check className="text-positive-text" /> : <Copy />}
      <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
    </Button>
  );
}

/** Shows the wallet's two receive addresses: Arkade (off-chain, instant) and on-chain (boarding). */
export function ReceiveDialog() {
  const addresses = useWalletStore((s) => s.addresses);
  const [selected, setSelected] = useState<Kind>("ark");

  const options = addresses
    ? [
        {
          kind: "ark" as const,
          tab: "Arkade",
          label: "Arkade address",
          badge: "off-chain · instant",
          hint: "For payments from Arkade wallets. This is also where your payouts and refunds land.",
          value: addresses.offchainAddress,
        },
        {
          kind: "onchain" as const,
          tab: "On-chain",
          label: "Boarding address (on-chain)",
          badge: "on-chain · Bitcoin",
          hint: "For payments from any Bitcoin wallet. Funds show up under Onboarding first.",
          value: addresses.boardingAddress,
        },
      ]
    : [];
  const current = options.find((o) => o.kind === selected) ?? options[0];

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button action="positive">
          <ArrowDownToLine />
          Receive
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Receive Bitcoin</DialogTitle>
          <DialogDescription>Show the QR code to the payer, or copy the address.</DialogDescription>
        </DialogHeader>

        {!current ? (
          <Alert action="negative" icon={<CloudOff />}>
            <AlertDescription>
              Addresses unavailable: the Arkade operator is unreachable. Try again later.
            </AlertDescription>
          </Alert>
        ) : (
          <div className="flex flex-col gap-6">
            <SegmentedControl
              aria-label="Address type"
              value={current.kind}
              onValueChange={(v) => setSelected(v as Kind)}
              className="w-full"
            >
              {options.map((o) => (
                <SegmentedControlItem key={o.kind} value={o.kind} className="flex-1">
                  {o.tab}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
            {/* Dark on light with a quiet zone, so it scans in both themes. */}
            <div className="mx-auto w-full max-w-64 rounded-lg border border-border bg-white p-4">
              <QRCodeSVG
                value={current.value}
                size={256}
                level="M"
                marginSize={0}
                bgColor="#ffffff"
                fgColor="#000000"
                title={`QR code of your ${current.label}`}
                className="block h-auto w-full"
              />
            </div>
            <Field>
              <div className="flex items-center justify-between gap-2">
                <FieldLabel>{current.label}</FieldLabel>
                <Badge variant="soft" action="muted">
                  {current.badge}
                </Badge>
              </div>
              <InputGroup>
                <InputGroupInput readOnly mono value={current.value} />
                <InputGroupAddon>
                  <CopyButton text={current.value} label={current.label} />
                </InputGroupAddon>
              </InputGroup>
              <FieldDescription>{current.hint}</FieldDescription>
            </Field>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
