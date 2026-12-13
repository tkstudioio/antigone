"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Camera, KeyRound } from "lucide-react";
import { Controller, useForm } from "react-hook-form";
import * as z from "zod";

import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { parseReceiptCode } from "@/lib/receipt-code";

const codeFormSchema = z.object({
  code: z.string().superRefine((value, ctx) => {
    const parsed = parseReceiptCode(value);
    if (parsed.ok) return;
    ctx.addIssue({
      code: "custom",
      message:
        parsed.error === "typo"
          ? "Check the code for a typo"
          : "This does not look like a receipt code",
    });
  }),
});
type CodeFormValues = z.infer<typeof codeFormSchema>;

/** The part of the Shape Detection API this form uses (not in the TypeScript DOM lib). */
type BarcodeDetectorLike = {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
};
type BarcodeDetectorCtor = new (options: { formats: string[] }) => BarcodeDetectorLike;

const noopSubscribe = () => () => {};
const scannerSupported = () => "BarcodeDetector" in window;

/**
 * Asks for the receipt code (typed, pasted from the PDF, or scanned from its QR). The code is
 * checked here (format, then the check group) and handed to `onSubmit`; it is never stored.
 */
export function ReceiptCodeForm({ onSubmit }: { onSubmit: (input: string) => void }) {
  const form = useForm<CodeFormValues>({
    defaultValues: { code: "" },
    resolver: zodResolver(codeFormSchema),
  });
  const canScan = useSyncExternalStore(noopSubscribe, scannerSupported, () => false);
  const [scanning, setScanning] = useState(false);

  return (
    <form
      className="space-y-3"
      onSubmit={form.handleSubmit((values) => onSubmit(values.code))}
      noValidate
    >
      <Controller
        control={form.control}
        name="code"
        render={({ field, fieldState }) => (
          <Field data-invalid={fieldState.invalid}>
            <FieldLabel htmlFor="receipt-code">Receipt code</FieldLabel>
            <Input
              {...field}
              id="receipt-code"
              aria-invalid={fieldState.invalid}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              className="font-mono"
              placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
            />
            <FieldDescription>
              The code from your PDF receipt. Capitals, spaces and dashes do not matter.
            </FieldDescription>
            {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
          </Field>
        )}
      />
      {scanning && (
        <QrScanner
          onValue={(value) => {
            form.setValue("code", value, { shouldValidate: true });
            setScanning(false);
          }}
          onStop={() => setScanning(false)}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit">
          <KeyRound />
          Unlock receipt
        </Button>
        {canScan && !scanning && (
          <Button type="button" variant="outline" onClick={() => setScanning(true)}>
            <Camera />
            Scan QR
          </Button>
        )}
      </div>
    </form>
  );
}

/**
 * Reads the camera until a QR code is found (`BarcodeDetector`), then hands its text over and
 * stops. A denied or missing camera shows a message; the video never leaves this browser.
 */
function QrScanner({ onValue, onStop }: { onValue: (value: string) => void; onStop: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  // Keep the latest callback without restarting the camera on every render.
  const onValueRef = useRef(onValue);
  useEffect(() => {
    onValueRef.current = onValue;
  });

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    let cancelled = false;

    async function start() {
      try {
        const Detector = (window as unknown as { BarcodeDetector: BarcodeDetectorCtor })
          .BarcodeDetector;
        const detector = new Detector({ formats: ["qr_code"] });
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
        });
        if (cancelled || !video.current) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        video.current.srcObject = stream;
        await video.current.play();
        timer = setInterval(async () => {
          if (!video.current) return;
          try {
            const [found] = await detector.detect(video.current);
            if (found?.rawValue && !cancelled) {
              cancelled = true;
              clearInterval(timer);
              onValueRef.current(found.rawValue);
            }
          } catch {
            // A frame that cannot be read is skipped.
          }
        }, 300);
      } catch {
        stream?.getTracks().forEach((track) => track.stop());
        if (!cancelled) {
          setError("Camera unavailable or permission denied. Type the code instead.");
        }
      }
    }
    void start();

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  return (
    <div className="space-y-2">
      {error ? (
        <p className="text-sm text-negative" role="alert">
          {error}
        </p>
      ) : (
        <video ref={video} muted playsInline className="w-full max-w-xs rounded-sm border" />
      )}
      <Button type="button" variant="ghost" size="sm" onClick={onStop}>
        Stop scanning
      </Button>
    </div>
  );
}
