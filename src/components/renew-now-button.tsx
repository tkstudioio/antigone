"use client";

import { useState } from "react";
import { Button } from "@tkstudio/design-system";
import { Check, RefreshCw } from "lucide-react";

import { formatDateTime } from "@/components/common/format";
import { useRenewCoin } from "@/hooks/payments";
import { CoinBusyError } from "@/lib/contract/spend";
import type { VerifiedPayment } from "@/lib/contract/verify";

/**
 * Renew one payment's funds now, with no key (the renewal job does the same every 15 minutes). It
 * waits for the next network round, so it can take about a minute. Disabled without a verified
 * contract, and disabled with the date (`opensAt`) before the renewal window instead of failing;
 * the hook still refuses when it is too early and when a fee would be charged.
 */
export function RenewNowButton({
  paymentId,
  verified,
  outpoint,
  opensAt = null,
}: {
  paymentId: string;
  verified: VerifiedPayment | null;
  outpoint: string;
  /** When the renewal window opens, if known (the funds' expiry minus the renewal window). */
  opensAt?: Date | null;
}) {
  const renew = useRenewCoin(paymentId);
  const [now] = useState(() => Date.now());
  const early = opensAt !== null && opensAt.getTime() > now;
  return (
    <div className="flex flex-col items-start gap-1.5">
      <Button
        size="sm"
        variant="outline"
        action="muted"
        loading={renew.isPending}
        disabled={!verified || early}
        onClick={() => verified && renew.mutate({ verified, outpoint })}
      >
        {!renew.isPending && <RefreshCw />}
        Renew now
      </Button>
      {early && opensAt && (
        <p className="text-xs text-muted-foreground">
          Opens {formatDateTime(opensAt.toISOString())}
        </p>
      )}
      {renew.isPending && (
        <p className="text-xs text-muted-foreground">Waiting for the next round, up to a minute…</p>
      )}
      {renew.isSuccess &&
        (renew.data.kind === "submitted" ? (
          <p className="flex items-center gap-1 text-xs text-positive-text">
            <Check className="size-3" aria-hidden />
            Renewed just now
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">These funds have already moved</p>
        ))}
      {renew.error instanceof CoinBusyError && (
        <p className="text-xs text-warning-text">Not renewed. {renew.error.message}.</p>
      )}
    </div>
  );
}
