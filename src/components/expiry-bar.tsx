"use client";

import { cn } from "@/lib/utils";
import { expiryProgress } from "@/lib/pay-page-stage";

/** The last minute is the only time the bar changes colour. */
const URGENT_MS = 60_000;

/**
 * The time left to pay: a slim bar that drains and a quiet countdown, driven by the page clock.
 * Calm until the last minute, then warning-coloured.
 */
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
  const urgent = Date.parse(expiresAt) - nowMs <= URGENT_MS;

  return (
    <div className="space-y-1.5">
      <div
        role="progressbar"
        aria-label="Time left to pay"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={`${label} left`}
        className="h-1 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-1000 ease-linear motion-reduce:transition-none",
            urgent ? "bg-warning" : "bg-primary"
          )}
          style={{ width: `${percent}%` }}
        />
      </div>
      <p
        className={cn(
          "text-center text-xs tabular-nums",
          urgent ? "text-warning-text" : "text-muted-foreground"
        )}
      >
        {label} left to pay
      </p>
    </div>
  );
}
