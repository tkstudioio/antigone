"use client";

import { Card, CardContent, CardHeader, CardTitle } from "@tkstudio/design-system";
import { KeyRound } from "lucide-react";

import { CopyButton } from "@/components/common/copy-button";
import { SaveReceiptButton } from "@/components/save-receipt-button";
import type { ReceiptPdfData } from "@/lib/receipt-pdf";

/** Why to keep it, and to keep it private: the code derives the buyer key, and the PDF carries the code. */
export const KEEP_RECEIPT_NOTE =
  "Save this receipt: without it you can't collect a refund from another device. Anyone who has it can collect it too.";

/** The same for a buyer whose refunds go to an address of their own. */
export const KEEP_RECEIPT_WALLET_NOTE =
  "Refunds go to the wallet you chose. Keep this receipt private: you need it to report a problem or accept a partial refund.";

type KeepReceiptProps = {
  code: string;
  pdfData: ReceiptPdfData;
  /** Refunds go to an address the buyer entered, and no money waits in the receipt's own wallet. */
  refundsToWallet?: boolean;
};

/** How to keep the receipt: the PDF first, the code as a plain copy. The code is never shown. */
export function KeepReceipt({ code, pdfData, refundsToWallet = false }: KeepReceiptProps) {
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <p className="text-sm text-pretty text-muted-foreground">
        {refundsToWallet ? KEEP_RECEIPT_WALLET_NOTE : KEEP_RECEIPT_NOTE}
      </p>
      <div className="flex flex-col items-center gap-1">
        <SaveReceiptButton data={pdfData} variant="link" action="primary" />
        <CopyButton
          value={code}
          label="Copy receipt code"
          text="Copy receipt code"
          successText="Receipt code copied"
          showLabel
        />
      </div>
    </div>
  );
}

/**
 * "Keep your receipt" as a card of its own, for the stages without the paper receipt
 * (`ReceiptTicket` has the same part): save the PDF, copy the code, and why it matters.
 * The code derives the buyer key, so it is the only way to manage this payment from another device.
 * There is no input and no gate.
 */
export function ReceiptCodeCard(props: KeepReceiptProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <KeyRound className="size-4 text-muted-foreground" />
          Keep your receipt
        </CardTitle>
      </CardHeader>
      <CardContent>
        <KeepReceipt {...props} />
      </CardContent>
    </Card>
  );
}
