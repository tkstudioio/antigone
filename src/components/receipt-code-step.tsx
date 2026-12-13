"use client";

import { Fragment, useState } from "react";
import { toast } from "react-toastify";
import { Check, Copy, KeyRound } from "lucide-react";

import { DownloadReceiptButton } from "@/components/download-receipt-button";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { codeGroup } from "@/lib/receipt-code";
import type { ReceiptPdfData } from "@/lib/receipt-pdf";

type Props = {
  /** The formatted code (9 groups joined with dashes). */
  code: string;
  pdfData: ReceiptPdfData;
  /** Called once the buyer typed the 8th group and continues. */
  onSaved: () => void;
};

/**
 * Step 2: the receipt code derives the buyer key. It is the only way to release, dispute or get a
 * refund later, so the QR stays hidden until the buyer proves they have it by typing the 8th group.
 * Downloading the PDF does not skip that gate.
 */
export function ReceiptCodeStep({ code, pdfData, onSaved }: Props) {
  const [copied, setCopied] = useState(false);
  const [typed, setTyped] = useState("");
  const matches = typed.trim().toUpperCase() === codeGroup(code, 8).toUpperCase();
  const { receiptUrl } = pdfData;

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      toast.error("Could not copy: select the code and copy it by hand");
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Save your receipt code</CardTitle>
        <CardDescription>
          This code controls your payment from this device or any other. Write it down or download
          the PDF receipt.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <p
          className="rounded-sm border bg-muted px-4 py-3 font-mono text-base"
          aria-label="Receipt code"
        >
          {/* Lines break only after a dash, never inside a group. */}
          {code.split("-").map((group, i) => (
            <Fragment key={i}>
              {i > 0 && (
                <>
                  -<wbr />
                </>
              )}
              <span className="whitespace-nowrap">{group}</span>
            </Fragment>
          ))}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={copy}>
            {copied ? <Check className="text-positive" /> : <Copy />}
            <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
          </Button>
          <DownloadReceiptButton data={pdfData} />
        </div>
        <p className="text-sm text-muted-foreground">
          Receipt page (no code in it):{" "}
          <a href={receiptUrl} className="font-mono break-all underline">
            {receiptUrl}
          </a>
        </p>
        <Alert action="primary">
          <KeyRound />
          <AlertTitle>Keep it private</AlertTitle>
          <AlertDescription>
            This code is the only way to release, dispute or recover a refund for this payment.
            Nobody can recover it for you. Keep it like a paper receipt.
          </AlertDescription>
        </Alert>
        <div className="space-y-2">
          <Label htmlFor="receipt-code-group">Type the 8th group to continue</Label>
          <Input
            id="receipt-code-group"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={4}
            className="font-mono"
            placeholder="XXXX"
          />
        </div>
      </CardContent>
      <CardFooter>
        <Button disabled={!matches} onClick={onSaved}>
          Continue to payment
        </Button>
      </CardFooter>
    </Card>
  );
}
