"use client";

import { Fragment } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@tkstudio/design-system";
import { KeyRound } from "lucide-react";

import { CopyButton } from "@/components/common/copy-button";
import { DownloadReceiptButton } from "@/components/download-receipt-button";
import type { ReceiptPdfData } from "@/lib/receipt-pdf";

/**
 * "Keep your receipt": the receipt code (copy, download) and why it matters, in one sentence. The
 * code derives the buyer key, so it is the only way to manage this payment from another device.
 * Shown once the payment is made, never next to the QR; there is no input and no gate.
 */
export function ReceiptCodeCard({ code, pdfData }: { code: string; pdfData: ReceiptPdfData }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <KeyRound className="size-4 text-muted-foreground" />
          Keep your receipt
        </CardTitle>
        <CardDescription>
          This code is the only way to manage this payment from another device. Nobody can recover
          it for you.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-start gap-2 rounded-md border bg-muted px-3 py-2.5">
          <p className="min-w-0 flex-1 font-mono text-sm" aria-label="Receipt code">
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
          <CopyButton value={code} label="Copy receipt code" successText="Receipt code copied" />
        </div>
        <DownloadReceiptButton data={pdfData} label="Download receipt (PDF)" />
      </CardContent>
    </Card>
  );
}
