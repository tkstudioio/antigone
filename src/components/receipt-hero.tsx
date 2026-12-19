"use client";

import { useEffect, useState } from "react";
import { Check, RotateCcw, Scale } from "lucide-react";

import { Amount, Card, CardContent, Muted, Typography } from "@tkstudio/design-system";
import type { ReceiptHeroText, ReceiptTone } from "@/components/receipt-presentation";
import { cn, formatPrice } from "@/lib/utils";

const TONE_CLASS: Record<ReceiptTone, string> = {
  positive: "bg-positive/10 text-positive-text",
  primary: "bg-primary/10 text-primary-text",
  warning: "bg-warning/10 text-warning-text",
  muted: "bg-muted text-muted-foreground",
};

const RING_CLASS: Record<ReceiptTone, string> = {
  positive: "bg-positive/25",
  primary: "bg-primary/25",
  warning: "bg-warning/25",
  muted: "bg-muted",
};

/**
 * The receipt's status hero: a mark, what happened in one line, the amount, who and when, then the
 * receipt actions (`children`). `celebrate` plays the success moment once (CSS transitions only,
 * off under `prefers-reduced-motion`). `notice` is the inline confirmation of what the buyer just
 * did.
 */
export function ReceiptHero({
  hero,
  status,
  amount,
  merchant,
  dateLabel,
  celebrate,
  notice,
  children,
}: {
  hero: ReceiptHeroText;
  status: string;
  amount: number;
  merchant: string;
  /** When the payment was made, already formatted. */
  dateLabel: string | null;
  celebrate: boolean;
  notice: string | null;
  children?: React.ReactNode;
}) {
  const [entered, setEntered] = useState(!celebrate);
  const [ringDone, setRingDone] = useState(!celebrate);
  useEffect(() => {
    if (!celebrate) return;
    const enter = setTimeout(() => setEntered(true), 30);
    const ring = setTimeout(() => setRingDone(true), 1500);
    return () => {
      clearTimeout(enter);
      clearTimeout(ring);
    };
  }, [celebrate]);

  const Icon = status === "refunded" ? RotateCcw : status === "disputed" ? Scale : Check;

  return (
    <Card className="overflow-hidden">
      <CardContent className="flex flex-col items-center gap-4 py-8 text-center">
        <div className="relative">
          {!ringDone && (
            <span
              aria-hidden
              className={cn(
                "absolute inset-0 rounded-full motion-safe:animate-ping",
                RING_CLASS[hero.tone]
              )}
            />
          )}
          <div
            className={cn(
              "relative flex size-16 items-center justify-center rounded-full transition duration-500 ease-out motion-reduce:transition-none",
              TONE_CLASS[hero.tone],
              entered ? "scale-100 opacity-100" : "scale-50 opacity-0"
            )}
          >
            <Icon
              className={cn(
                "size-8 transition duration-700 delay-150 motion-reduce:transition-none",
                entered ? "scale-100 opacity-100" : "scale-0 opacity-0"
              )}
              strokeWidth={2.5}
              aria-hidden
            />
          </div>
        </div>

        <div
          className={cn(
            "flex flex-col items-center gap-1 transition duration-500 delay-100 motion-reduce:transition-none",
            entered ? "translate-y-0 opacity-100" : "translate-y-2 opacity-0"
          )}
        >
          <Typography as="h1" variant="h2" className="text-balance">
            {hero.title}
          </Typography>
          <Amount>{formatPrice(amount)}</Amount>
          <Muted>
            {merchant}
            {dateLabel && ` · ${dateLabel}`}
          </Muted>
        </div>

        <div className="space-y-1">
          <p className="text-pretty">{hero.line}</p>
          {hero.hint && <p className="text-sm text-muted-foreground">{hero.hint}</p>}
        </div>

        {notice && (
          <p
            role="status"
            className="rounded-full bg-positive/10 px-3 py-1 text-sm text-positive-text"
          >
            {notice}
          </p>
        )}

        {children && (
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row [&>*]:w-full sm:[&>*]:w-auto">
            {children}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
