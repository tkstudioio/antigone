"use client";

import { expiryProgress } from "@/lib/pay-page-stage";

/** The time left to pay: a bar that drains and the countdown, driven by the page clock. */
export function ExpiryBar({
  expiresAt,
  ttlSec,
  nowMs,
}: {
  expiresAt: string;
  ttlSec: number;
  nowMs: number;
}) {
  const { fraction, label } = expiryProgress(Date.parse(expiresAt), ttlSec, nowMs);
  const percent = Math.round(fraction * 100);

  return (
    <div className="space-y-1">
      <div
        role="progressbar"
        aria-label="Time left to pay"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-2 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full bg-primary transition-[width] duration-1000"
          style={{ width: `${percent}%` }}
        />
      </div>
      <p className="text-sm text-muted-foreground">Time left to pay: {label}</p>
    </div>
  );
}
