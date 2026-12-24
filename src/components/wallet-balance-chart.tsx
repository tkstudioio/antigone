"use client";

import { useState } from "react";

import { formatDateTime } from "@/components/common/format";
import { formatPrice } from "@/lib/utils";
import { axisMax, balanceAt, type BalancePoint } from "@/lib/wallet/balance-history";

const DAY = 24 * 60 * 60 * 1000;
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });

function dateTick(at: number, span: number) {
  const options: Intl.DateTimeFormatOptions =
    span <= 2 * DAY
      ? { hour: "numeric", minute: "2-digit" }
      : span <= 300 * DAY
        ? { month: "short", day: "numeric" }
        : { month: "short", year: "numeric" };
  return new Date(at).toLocaleString("en-US", options);
}

/**
 * The balance over time as a stepped area: it changes only when a transaction does. Pointer or
 * arrow keys read the balance at a moment. `points` come from `balanceHistory` (oldest first).
 */
export function WalletBalanceChart({ points }: { points: BalancePoint[] }) {
  const [reading, setReading] = useState<number | null>(null);

  const from = points[0].at;
  const to = points[points.length - 1].at;
  const span = to - from;
  const max = axisMax(Math.max(...points.map((p) => p.balance)));
  const x = (at: number) => ((at - from) / span) * 100;
  const y = (balance: number) => 100 - (balance / max) * 100;

  const line = points
    .map((p, i) => (i === 0 ? `M0 ${y(p.balance)}` : `H${x(p.at)}V${y(p.balance)}`))
    .join("");
  // A range change can leave the last reading outside the new one.
  const at = reading === null ? null : Math.min(to, Math.max(from, reading));
  const shownAt = at ?? to;
  const shown = balanceAt(points, shownAt);

  function onKeyDown(e: React.KeyboardEvent) {
    const next = {
      ArrowLeft: points.findLast((p) => p.at < shownAt)?.at ?? from,
      ArrowRight: points.find((p) => p.at > shownAt)?.at ?? to,
      Home: from,
      End: to,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setReading(next);
  }

  return (
    <div className="flex flex-col gap-2 text-xs text-muted-foreground tabular-nums">
      <div className="flex gap-3">
        <div
          role="slider"
          tabIndex={0}
          aria-label="Balance over time"
          aria-valuemin={from}
          aria-valuemax={to}
          aria-valuenow={shownAt}
          aria-valuetext={`${formatPrice(shown)}, ${formatDateTime(new Date(shownAt).toISOString())}`}
          className="relative h-48 min-w-0 flex-1 cursor-crosshair touch-pan-y rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            setReading(from + ((e.clientX - box.left) / box.width) * span);
          }}
          onPointerLeave={() => setReading(null)}
          onBlur={() => setReading(null)}
          onKeyDown={onKeyDown}
        >
          {[0, 50, 100].map((top) => (
            <span
              key={top}
              aria-hidden
              style={{ top: `${top}%` }}
              className="absolute inset-x-0 border-t border-border"
            />
          ))}
          <svg
            aria-hidden
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="absolute inset-0 size-full overflow-visible"
          >
            <path d={`${line}V100H0Z`} className="fill-chart-1/10" />
            <path
              d={line}
              fill="none"
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
              className="stroke-chart-1"
            />
          </svg>
          {at !== null && (
            <span
              aria-hidden
              style={{ left: `${x(at)}%` }}
              className="absolute inset-y-0 border-l border-muted-foreground"
            />
          )}
          <span
            aria-hidden
            style={{ left: `${x(shownAt)}%`, top: `${y(shown)}%` }}
            className="absolute size-2 -translate-1/2 rounded-full bg-chart-1 ring-2 ring-card"
          />
          {at !== null && (
            <div
              aria-hidden
              // Slides from left- to right-aligned along the plot, so it never leaves it.
              style={{ left: `${x(at)}%`, transform: `translateX(-${x(at)}%)` }}
              className="pointer-events-none absolute -top-2 z-10 flex flex-col rounded-md border border-border bg-popover px-3 py-2 whitespace-nowrap shadow-md"
            >
              <span className="font-sans-semibold text-sm text-foreground">
                {formatPrice(shown)}
              </span>
              <span>{formatDateTime(new Date(at).toISOString())}</span>
            </div>
          )}
        </div>
        <div aria-hidden className="relative w-10 shrink-0">
          {[max, max / 2, 0].map((tick, i) => (
            <span
              key={i}
              style={{ top: `${i * 50}%` }}
              className="absolute left-0 -translate-y-1/2 leading-none"
            >
              {compact.format(tick)}
            </span>
          ))}
        </div>
      </div>
      <div aria-hidden className="mr-13 flex justify-between">
        <span>{dateTick(from, span)}</span>
        <span>{dateTick(from + span / 2, span)}</span>
        <span>Now</span>
      </div>
    </div>
  );
}
