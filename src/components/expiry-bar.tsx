"use client";

import { useEffect, useState } from "react";

import { expiryProgress } from "@/lib/pay-page-stage";

/** The time left to pay: a bar that drains and the countdown, re-rendered every second. */
export function ExpiryBar({ expiresAt, ttlSec }: { expiresAt: string; ttlSec: number }) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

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
