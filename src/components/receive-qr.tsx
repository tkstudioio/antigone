import { QRCodeSVG } from "qrcode.react";

/** The QR of the Receive dialog: dark on light with a quiet zone, so it scans in both themes. */
export function ReceiveQr({ value, title }: { value: string; title: string }) {
  return (
    <div className="mx-auto w-full max-w-60 rounded-xl border border-border bg-white p-4">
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
