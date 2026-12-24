"use client";

import { Fragment } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@tkstudio/design-system";
import { KeyRound } from "lucide-react";

import { CopyButton } from "@/components/common/copy-button";
import { DownloadReceiptButton } from "@/components/download-receipt-button";
import type { ReceiptPdfData } from "@/lib/receipt-pdf";

/** Why the code matters, in one sentence. */
export const RECEIPT_CODE_NOTE =
  "This code is the only way to manage this payment from another device. Nobody can recover it for you.";

/** The receipt code with its copy button. */
export function ReceiptCode({ code }: { code: string }) {
  return (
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
  );
}

/**
 * "Keep your receipt" as a card of its own, for the stages without the paper receipt
 * (`ReceiptTicket` prints the code itself): the receipt code (copy, download) and why it matters.
 * The code derives the buyer key, so it is the only way to manage this payment from another device.
 * There is no input and no gate.
 */
export function ReceiptCodeCard({ code, pdfData }: { code: string; pdfData: ReceiptPdfData }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <KeyRound className="size-4 text-muted-foreground" />
          Keep your receipt
        </CardTitle>
        <CardDescription>{RECEIPT_CODE_NOTE}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <ReceiptCode code={code} />
        <DownloadReceiptButton data={pdfData} label="Download receipt (PDF)" />
      </CardContent>
    </Card>
  );
}
