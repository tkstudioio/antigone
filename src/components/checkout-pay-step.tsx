"use client";

import { useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Check, Copy, ShieldCheck } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { InputGroup, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { formatPrice, satsToBtc } from "@/lib/utils";

type Props = {
  /** The VERIFIED contract: every value shown here was checked in this browser. */
  verified: VerifiedPayment;
  refundAddress: string;
};

type Kind = "ark" | "bip21";

export function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }
  return (
    <div className="space-y-1">
      <span className="text-sm font-medium">{label}</span>
      <InputGroup>
        <InputGroupInput readOnly value={value} aria-label={label} className="font-mono text-xs" />
        <InputGroupButton size="sm" onClick={copy} aria-label={`Copy ${label}`}>
          {copied ? <Check className="text-positive" /> : <Copy />}
          <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
        </InputGroupButton>
      </InputGroup>
    </div>
  );
}

/** QR codes need dark-on-light with a quiet zone to scan reliably, in both themes. */
export function QrBox({ value, title }: { value: string; title: string }) {
  return (
    <div className="mx-auto w-full max-w-64 rounded-md bg-white p-4">
      <QRCodeSVG
        value={value}
        size={256}
        level="M"
        marginSize={0}
        bgColor="#ffffff"
        fgColor="#000000"
        title={title}
        className="block h-auto w-full"
      />
    </div>
  );
}

const dateTime = (unixSec: number) =>
  new Date(unixSec * 1000).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

/**
 * Step 3: the QR, built ONLY from the verified result (address re-derived in this browser, amount
 * from the verified parameters). Never rendered from the server's raw values.
 */
export function CheckoutPayStep({ verified, refundAddress }: Props) {
  const [kind, setKind] = useState<Kind>("ark");
  const { params, address } = verified;
  const bip21 = `bitcoin:?ark=${address}&amount=${satsToBtc(params.amount)}`;
  const value = kind === "ark" ? address : bip21;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Pay {formatPrice(params.amount)}</CardTitle>
        <CardDescription>
          Send exactly this amount from an Arkade wallet to the contract address below.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <SegmentedControl
          aria-label="Payment request format"
          value={kind}
          onValueChange={setKind}
          options={[
            { value: "ark", label: "Arkade address" },
            { value: "bip21", label: "BIP21 (with amount)" },
          ]}
        />
        <QrBox value={value} title="QR code of the payment request" />
        <CopyField label="Contract address" value={address} />
        <CopyField label="Amount" value={String(params.amount)} />

        <div className="space-y-3 rounded-md border p-4 text-sm">
          <div className="flex items-center gap-2 font-medium">
            <ShieldCheck className="size-4 text-positive" />
            Verified in this browser
            <Badge action="positive" variant="outline">
              contract
            </Badge>
          </div>
          <ul className="space-y-1 text-muted-foreground">
            <li>
              The merchant receives {formatPrice(params.amount - params.fee)} at the payout address
              it signed; the gateway fee is {formatPrice(params.fee)}.
            </li>
            <li>You can open a dispute until {dateTime(params.claimAt)}.</li>
            <li>
              A refund can only go to <span className="font-mono break-all">{refundAddress}</span>.
            </li>
          </ul>
        </div>
      </CardContent>
    </Card>
  );
}
