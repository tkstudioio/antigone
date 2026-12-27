"use client";

import { useMemo, useState } from "react";
import { CloudOff, KeyRound, RefreshCw, TimerReset } from "lucide-react";
import { parseAsString, useQueryStates } from "nuqs";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Amount,
  Button,
  Card,
  CardContent,
  Muted,
  SegmentedControl,
  SegmentedControlItem,
  Skeleton,
} from "@tkstudio/design-system";

import { PageHeader } from "@/components/page-header";
import { ReceiveDialog } from "@/components/receive-dialog";
import { SendDialog } from "@/components/send-dialog";
import { WalletActivity } from "@/components/wallet-activity";
import { WalletLightning } from "@/components/wallet-lightning";
import { WalletBalanceChart } from "@/components/wallet-balance-chart";
import { useMerchantKey } from "@/hooks/accounts";
import {
  useRenewWalletCoins,
  useWalletActivity,
  useWalletBalance,
  useWalletExpiringCoins,
} from "@/hooks/wallet";
import { formatPrice } from "@/lib/utils";
import type { Activity } from "@/lib/wallet/activity";
import { balanceHistory, type BalanceRange } from "@/lib/wallet/balance-history";
import { useWalletStore } from "@/stores/wallet";

/**
 * Warns about wallet funds close to their batch expiry: the operator sweeps a coin at expiry, so it
 * has to be refreshed. The SDK does it in the background while the app is open with the key
 * unlocked; the button does it now.
 */
function ExpiringCoinsAlert() {
  const expiring = useWalletExpiringCoins();
  const renew = useRenewWalletCoins();
  const data = expiring.data;
  if (!data || data.count === 0) return null;
  return (
    <Alert action="warning" icon={<TimerReset />}>
      <AlertTitle>Part of your balance needs refreshing</AlertTitle>
      <AlertDescription>
        <div className="flex flex-col gap-3">
          <p>
            {formatPrice(data.value)} will stop being spendable soon. Refreshing it keeps all of it
            available.
          </p>
          <Button
            size="sm"
            action="warning"
            variant="outline"
            className="self-start"
            loading={renew.isPending}
            onClick={() => renew.mutate()}
          >
            <RefreshCw />
            Refresh balance
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

const RANGES: Record<BalanceRange, { label: string; period: string | null }> = {
  "7d": { label: "7D", period: "in the last 7 days" },
  "30d": { label: "30D", period: "in the last 30 days" },
  "90d": { label: "90D", period: "in the last 90 days" },
  all: { label: "All", period: null },
};

/** The spendable balance and how it moved over the chosen period. */
function BalanceCard({ activities }: { activities: Activity[] }) {
  const balance = useWalletBalance();
  const [range, setRange] = useState<BalanceRange>("30d");
  const { data, dataUpdatedAt } = balance;
  const points = useMemo(
    () =>
      data && activities.length > 0
        ? // Everything off-chain, not only what is spendable this second: that is what the history adds up to.
          // A Lightning send still locked in its swap has left in the history: it is left out.
          balanceHistory(
            activities,
            data.total - data.boarding.total - data.contractLocked,
            range,
            dataUpdatedAt
          )
        : null,
    [activities, data, dataUpdatedAt, range]
  );

  if (balance.isLoading) return <Skeleton className="h-36 w-full" />;
  if (!data) {
    return (
      <Alert action="negative">
        <AlertTitle>Could not load your balance</AlertTitle>
        <AlertDescription>
          <div className="flex flex-col items-start gap-3">
            <p>It refreshes by itself, or you can try now.</p>
            <Button
              size="sm"
              variant="outline"
              action="negative"
              loading={balance.isFetching}
              onClick={() => void balance.refetch()}
            >
              Try again
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    );
  }

  const incoming = data.boarding.total;
  const change = points ? points[points.length - 1].balance - points[0].balance : 0;
  const { period } = RANGES[range];

  return (
    <Card size="sm">
      <CardContent className="flex flex-col gap-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex flex-col gap-1">
            <Muted>Available balance</Muted>
            <Amount>{formatPrice(data.available)}</Amount>
            {points && period && (
              <Muted>
                {change === 0
                  ? `No change ${period}`
                  : `${change > 0 ? "+" : "−"}${formatPrice(Math.abs(change))} ${period}`}
              </Muted>
            )}
            {incoming > 0 && (
              <Muted>
                + {formatPrice(incoming)}{" "}
                <span className="text-warning-text">Incoming · confirming</span>
              </Muted>
            )}
          </div>
          {points && (
            <SegmentedControl
              aria-label="Chart period"
              className="self-start"
              value={range}
              onValueChange={(v) => setRange(v as BalanceRange)}
            >
              {(Object.keys(RANGES) as BalanceRange[]).map((r) => (
                <SegmentedControlItem key={r} value={r}>
                  {RANGES[r].label}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          )}
        </div>
        {points && <WalletBalanceChart points={points} />}
      </CardContent>
    </Card>
  );
}

const DESCRIPTION = {
  merchant: "Your payouts and refunds land here.",
  admin: "Gateway fees land here.",
};

/**
 * The wallet of the unlocked key as a dashboard: Deposit and Withdraw in the header, the balance with
 * its chart, then the activity. The same key signs in, receives payouts and refunds, and owns this
 * wallet; it works for merchants and the admin alike (`area`: the admin has no payments to link
 * activity to).
 */
export function WalletOverview({ area = "merchant" }: { area?: "merchant" | "admin" }) {
  const key = useMerchantKey();
  const wallet = useWalletStore((s) => s.wallet);
  const init = useWalletStore((s) => s.init);
  const activity = useWalletActivity({ lookupPayments: area === "merchant" });
  const [{ tx }, setQuery] = useQueryStates({ tx: parseAsString });
  const [retrying, setRetrying] = useState(false);

  if (!key) {
    return (
      <>
        <PageHeader title="Wallet" description={DESCRIPTION[area]} />
        <Alert action="warning" icon={<KeyRound />}>
          <AlertTitle>Your wallet is locked</AlertTitle>
          <AlertDescription>
            Enter your passphrase in the unlock window to see your balance and activity.
          </AlertDescription>
        </Alert>
      </>
    );
  }
  if (!wallet) {
    return (
      <>
        <PageHeader title="Wallet" description={DESCRIPTION[area]} />
        <Alert action="muted" icon={<CloudOff />}>
          <AlertTitle>Connecting to your wallet…</AlertTitle>
          <AlertDescription>
            <div className="flex flex-col items-start gap-3">
              <p>This takes a moment. If it does not clear, the network is not reachable yet.</p>
              <Button
                size="sm"
                variant="outline"
                action="muted"
                loading={retrying}
                onClick={() => {
                  setRetrying(true);
                  void init(key.privateKey, key.pubkey).finally(() => setRetrying(false));
                }}
              >
                Try now
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      </>
    );
  }

  const viewTransaction = (txid: string) => void setQuery({ tx: txid });

  return (
    <>
      <PageHeader
        title="Wallet"
        description={DESCRIPTION[area]}
        actions={
          <>
            <SendDialog onViewTransaction={viewTransaction} />
            <ReceiveDialog onViewTransaction={viewTransaction} />
          </>
        }
      />
      <ExpiringCoinsAlert />
      <BalanceCard activities={activity.activities} />
      <WalletLightning />
      <WalletActivity
        activities={activity.activities}
        isLoading={activity.isLoading}
        isError={activity.isError}
        onRetry={() => void activity.refetch()}
        selectedTx={tx}
        onSelectTx={(txid) => void setQuery({ tx: txid })}
      />
    </>
  );
}
