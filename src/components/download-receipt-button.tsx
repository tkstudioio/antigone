"use client";

import { useRef, useState } from "react";
import { QRCodeCanvas } from "qrcode.react";
import { Download } from "lucide-react";
import { Button, toast, type ButtonProps } from "@tkstudio/design-system";

import { buildReceiptPdf, type ReceiptPdfData } from "@/lib/receipt-pdf";

type Props = {
  data: ReceiptPdfData;
  /** The button's label (default "Download receipt"). */
  label?: string;
} & Pick<ButtonProps, "variant" | "action" | "size" | "className">;

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/**
 * Builds the receipt PDF in this browser and saves it. The code, its QR and the PDF never leave
 * the page: nothing is uploaded, only a blob URL is used for the download.
 */
export function DownloadReceiptButton({
  data,
  label = "Download receipt",
  variant = "outline",
  action,
  size,
  className,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [building, setBuilding] = useState(false);

  async function download() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setBuilding(true);
    try {
      const qrPng = dataUrlToBytes(canvas.toDataURL("image/png"));
      const bytes = await buildReceiptPdf(data, qrPng);
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `antigone-receipt-${data.paymentId}.pdf`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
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
        <QRCodeCanvas
          ref={canvasRef}
          value={data.code.replace(/-/g, "")}
          size={256}
          marginSize={2}
        />
      </div>
      <Button
        type="button"
        variant={variant}
        action={action}
        size={size}
        className={className}
        onClick={download}
        loading={building}
      >
        {!building && <Download />}
        {label}
      </Button>
    </>
  );
}
