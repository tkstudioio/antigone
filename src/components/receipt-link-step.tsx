"use client";

import { useState } from "react";
import { Check, Copy, Download, KeyRound } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { InputGroup, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { confirmReceiptSaved } from "@/hooks/checkout";
import { receiptLink } from "@/lib/checkout-key";

type Props = {
  paymentId: string;
  privateKey: string;
  pubkey: string;
  /** Called after this browser dropped the key (the receipt page keeps it in memory). */
  onSaved?: () => void;
};

/**
 * Step 2: the receipt link carries the buyer key in its fragment (`#k=…`, never sent to the
 * server). It is the only way to release, dispute or get a refund later, so the QR stays hidden
 * until the buyer confirms it is saved; then the key is dropped from this browser.
 */
export function ReceiptLinkStep({ paymentId, privateKey, pubkey, onSaved }: Props) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const link = receiptLink(window.location.origin, paymentId, privateKey);

  async function copy() {
    await navigator.clipboard.writeText(link);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  function download() {
    const text = `Antigone Pay receipt for payment ${paymentId}\n\nKeep this link private: it controls your refund and dispute rights.\n\n${link}\n`;
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `receipt-${paymentId}.txt`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Save your receipt link</CardTitle>
        <CardDescription>
          This link holds the key of your payment. With it you can release the payment early, open a
          dispute or follow a refund, and to pay later if you have not paid yet. Nobody, not even
          the gateway, can recover it for you.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <InputGroup>
          <InputGroupInput
            readOnly
            value={link}
            aria-label="Receipt link"
            className="font-mono text-xs"
          />
          <InputGroupButton size="sm" onClick={copy} aria-label="Copy the receipt link">
            {copied ? <Check className="text-positive" /> : <Copy />}
            <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
          </InputGroupButton>
        </InputGroup>
        <Button variant="outline" action="muted" size="sm" onClick={download}>
          <Download />
          Download as a file
        </Button>
        <Alert action="primary">
          <KeyRound />
          <AlertTitle>Keep it private</AlertTitle>
          <AlertDescription>
            Anyone with this link can act as you on this payment. Once you continue, this browser
            forgets the key.
          </AlertDescription>
        </Alert>
        <div className="flex items-start gap-3">
          <Checkbox
            id="receipt-saved"
            checked={saved}
            onCheckedChange={(value) => setSaved(value === true)}
          />
          <Label htmlFor="receipt-saved" className="leading-snug">
            I saved the receipt link somewhere safe
          </Label>
        </div>
      </CardContent>
      <CardFooter>
        <Button
          disabled={!saved}
          onClick={() => {
            onSaved?.();
            confirmReceiptSaved(paymentId, pubkey);
          }}
        >
          Continue to payment
        </Button>
      </CardFooter>
    </Card>
  );
}
