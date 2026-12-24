"use client";

import { Zap } from "lucide-react";
import { match } from "ts-pattern";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  Muted,
} from "@tkstudio/design-system";

import { CopyButton } from "@/components/common/copy-button";
import { formatDateTime } from "@/components/common/format";
import { Medallion } from "@/components/common/ticket";
import { useNow } from "@/hooks/use-now";
import { useRecoverSwap, useWalletSwaps } from "@/hooks/wallet-lightning";
import { openSwaps, type WalletSwap } from "@/lib/lightning/wallet-swaps";
import { formatPrice } from "@/lib/utils";
import { useLightningStore } from "@/stores/lightning";

const when = (sec: number) => formatDateTime(new Date(sec * 1000).toISOString());

/** Title and explanation of an unfinished swap. */
function describe(swap: WalletSwap, nowSec: number): { title: string; text: string } {
  const amount = formatPrice(swap.sats);
  if (swap.direction === "receive") {
    return match(swap.status)
      .with("arriving", () => ({
        title: `Receiving ${amount}`,
        text: "Paid. Keep the app open and unlocked until it is in your wallet.",
      }))
      .with("missed", () => ({
        title: `${amount} did not arrive`,
        text: "The payment was not completed in time, so it goes back to the payer. Ask them to pay a new invoice.",
      }))
      .with("stuck", () => ({
        title: `Receiving ${amount} needs attention`,
        text: swap.failure ?? "The payment could not be completed.",
      }))
      .otherwise(() => ({
        title: `Waiting for ${amount}`,
        text: `Invoice valid until ${when(swap.expiresAtSec)}. Keep the app open and unlocked.`,
      }));
  }
  if (swap.status === "sending") {
    return swap.fundingTxid
      ? {
          title: `Sending ${amount}`,
          text: `If it does not go through, ${formatPrice(swap.giveSats)} come back after ${when(swap.refundAtSec)}, while the app is open and unlocked in this browser.`,
        }
      : { title: `Sending ${amount}`, text: "Checking whether the payment left your wallet." };
  }
  return {
    title: `Sending ${amount} did not go through`,
    text:
      swap.status === "returning"
        ? `${formatPrice(swap.giveSats)} are coming back. Keep the app open and unlocked.`
        : `${formatPrice(swap.giveSats)} are not back yet: ${
            nowSec < swap.refundAtSec
              ? `open the app in this browser after ${when(swap.refundAtSec)}`
              : "keep the app open and unlocked in this browser"
          }.${swap.failure ? ` (${swap.failure})` : ""}`,
  };
}

/**
 * Lightning payments that are not finished: open invoices, sends on their way, and the ones that
 * did not go through and are waiting to come back. Hidden when there are none.
 */
export function WalletLightning() {
  const swaps = useWalletSwaps();
  const recover = useRecoverSwap();
  const error = useLightningStore((s) => s.error);
  const nowSec = Math.floor(useNow(10_000) / 1000);
  const open = openSwaps(swaps.data ?? [], nowSec);
  if (open.length === 0) return null;

  return (
    <Card size="sm" role="region" aria-labelledby="wallet-lightning">
      <CardContent className="flex flex-col gap-4">
        <h2 id="wallet-lightning" className="font-sans-semibold text-base text-heading">
          Lightning in progress
        </h2>
        {error && (
          <Alert action="warning">
            <AlertTitle>Lightning is not connected</AlertTitle>
            <AlertDescription>
              These payments go on as soon as it is: the app tries again by itself. ({error})
            </AlertDescription>
          </Alert>
        )}
        <ul className="flex flex-col gap-4">
          {open.map((swap) => {
            const { title, text } = describe(swap, nowSec);
            const recoverable =
              swap.direction === "send" && swap.blocked && nowSec >= swap.refundAtSec;
            return (
              <li key={swap.id} className="flex items-start gap-3">
                <Medallion>
                  <Zap />
                </Medallion>
                <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
                  <p className="font-sans-medium text-sm">{title}</p>
                  <Muted className="text-xs break-words">{text}</Muted>
                  {swap.status === "waiting" && swap.bolt11 && (
                    <CopyButton
                      showLabel
                      value={swap.bolt11}
                      label="Copy Lightning invoice"
                      className="mt-1 border border-border"
                    />
                  )}
                  {recoverable && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="mt-1"
                      loading={recover.isPending}
                      onClick={() => recover.mutate(swap)}
                    >
                      Try to recover
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
