"use client";

import { useRef, useState } from "react";
import { QRCodeCanvas } from "qrcode.react";
import { Download } from "lucide-react";
import { Button, toast, type ButtonProps } from "@tkstudio/design-system";

import { buildReceiptPdf, type ReceiptPdfData } from "@/lib/receipt-pdf";
import { saveFile } from "@/lib/save-file";

type Props = {
  data: ReceiptPdfData;
} & Pick<ButtonProps, "variant" | "action" | "size" | "className">;

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/**
 * Builds the receipt PDF in this browser and hands it to the buyer (`saveFile`: the share sheet on a
 * phone, a download elsewhere). Nothing is uploaded; its QR is the receipt link, which holds the code.
 */
export function SaveReceiptButton({ data, variant = "outline", action, size, className }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [building, setBuilding] = useState(false);

  async function save() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setBuilding(true);
    try {
      const qrPng = dataUrlToBytes(canvas.toDataURL("image/png"));
      const bytes = await buildReceiptPdf(data, qrPng);
      const name = `antigone-receipt-${data.paymentId}.pdf`;
      await saveFile(new File([bytes as BlobPart], name, { type: "application/pdf" }));
    } catch (error) {
      console.error(
        "Receipt PDF failed:",
        error instanceof Error ? error.message : "unknown error"
      );
      toast.error("Could not build the receipt");
    } finally {
      setBuilding(false);
    }
  }

  return (
    <>
      <div className="hidden" aria-hidden>
        <QRCodeCanvas ref={canvasRef} value={data.receiptUrl} size={640} marginSize={2} />
      </div>
      <Button
        type="button"
        variant={variant}
        action={action}
        size={size}
        className={className}
        onClick={save}
        loading={building}
      >
        Save receipt
        {!building && <Download />}
      </Button>
    </>
  );
}
