"use client";

import { useState } from "react";
import { ArrowDownToLine, Check, CloudOff, Copy } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";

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
import { InputGroup, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { SegmentedControl } from "@/components/ui/segmented-control";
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
    <InputGroupButton size="sm" onClick={copy} aria-label={`Copy ${label}`}>
      {copied ? <Check className="text-positive" /> : <Copy />}
      <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
    </InputGroupButton>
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
        <Button action="positive" className="flex-1 font-semibold">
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
          <Alert action="negative">
            <CloudOff />
            <AlertDescription>
              Addresses unavailable: the Arkade operator is unreachable. Try again later.
            </AlertDescription>
          </Alert>
        ) : (
          <div className="space-y-6">
            <SegmentedControl
              aria-label="Address type"
              value={current.kind}
              onValueChange={setSelected}
              options={options.map((o) => ({ value: o.kind, label: o.tab }))}
            />
            {/* Dark on light with a quiet zone, so it scans in both themes. */}
            <div className="mx-auto w-full max-w-64 rounded-md bg-white p-4">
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
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{current.label}</span>
                <Badge action="muted" variant="outline" className="font-mono text-xs">
                  {current.badge}
                </Badge>
              </div>
              <InputGroup>
                <InputGroupInput
                  readOnly
                  value={current.value}
                  aria-label={current.label}
                  className="font-mono text-xs"
                />
                <CopyButton text={current.value} label={current.label} />
              </InputGroup>
              <p className="text-sm text-muted-foreground">{current.hint}</p>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
