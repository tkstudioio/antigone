"use client";

import { Fragment, useState } from "react";
import { toast } from "react-toastify";
import { Check, Copy, KeyRound } from "lucide-react";

import { DownloadReceiptButton } from "@/components/download-receipt-button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ReceiptPdfData } from "@/lib/receipt-pdf";

/**
 * The receipt code derives the buyer key: it is the only way to release, dispute or recover a
 * refund from another device. Shown beside the QR; there is no input and no gate.
 */
export function ReceiptCodeCard({ code, pdfData }: { code: string; pdfData: ReceiptPdfData }) {
  const [copied, setCopied] = useState(false);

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
        <CardTitle>Your receipt code</CardTitle>
        <CardDescription>Write it down or download the PDF receipt.</CardDescription>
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
        <Alert action="primary">
          <KeyRound />
          <AlertDescription>
            Save this code to release, dispute or recover a refund from another device. Nobody can
            recover it for you.
          </AlertDescription>
        </Alert>
      </CardContent>
    </Card>
  );
}
