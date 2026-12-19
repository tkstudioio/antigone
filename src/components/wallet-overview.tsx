"use client";

import { useState } from "react";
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
  Skeleton,
} from "@tkstudio/design-system";

import { PageHeader } from "@/components/page-header";
import { ReceiveDialog } from "@/components/receive-dialog";
import { SendDialog } from "@/components/send-dialog";
import { WalletActivity } from "@/components/wallet-activity";
import { useMerchantKey } from "@/hooks/accounts";
import {
  useRenewWalletCoins,
  useWalletActivity,
  useWalletBalance,
  useWalletExpiringCoins,
} from "@/hooks/wallet";
import { formatPrice } from "@/lib/utils";
import { useWalletStore } from "@/stores/wallet";

const DESCRIPTION: Record<"merchant" | "admin", string> = {
  merchant: "Your Bitcoin balance, and everything that came in or went out.",
  admin: "Gateway fees land here, and you can move them out.",
};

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

function BalanceCard() {
  const balance = useWalletBalance();
  const incoming = balance.data?.boarding.total ?? 0;
  return (
    <Card>
      <CardContent className="flex flex-col gap-1">
        <Muted>Balance</Muted>
        {balance.isLoading ? (
          <Skeleton className="h-9 w-56" />
        ) : balance.isError ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-muted-foreground">
              We could not load your balance. It refreshes by itself, or you can try now.
            </p>
            <Button
              size="sm"
              variant="outline"
              action="muted"
              onClick={() => void balance.refetch()}
            >
              Try again
            </Button>
          </div>
        ) : (
          <>
            <Amount>{formatPrice(balance.data?.available ?? 0)}</Amount>
            {incoming > 0 && (
              <Muted>
                + {formatPrice(incoming)}{" "}
                <span className="text-warning-text">Incoming · confirming</span>
              </Muted>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Balance, Send / Receive and the activity of the wallet of the unlocked key. The same key signs
 * in, receives payouts and refunds, and owns this wallet; it works for merchants and the admin
 * alike (`area`: the admin has no payments to link activity to).
 */
export function WalletOverview({ area = "merchant" }: { area?: "merchant" | "admin" }) {
  const key = useMerchantKey();
  const wallet = useWalletStore((s) => s.wallet);
  const init = useWalletStore((s) => s.init);
  const activity = useWalletActivity({ lookupPayments: area === "merchant" });
  const [{ tx }, setQuery] = useQueryStates({ tx: parseAsString });
  const [retrying, setRetrying] = useState(false);

  const header = <PageHeader title="Wallet" description={DESCRIPTION[area]} />;

  if (!key) {
    return (
      <>
        {header}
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
        {header}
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
        <Skeleton className="h-48 w-full" />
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
            <ReceiveDialog onViewTransaction={viewTransaction} />
            <SendDialog onViewTransaction={viewTransaction} />
          </>
        }
      />
      <ExpiringCoinsAlert />
      <BalanceCard />
      <WalletActivity
        activities={activity.activities}
        isLoading={activity.isLoading}
        isError={activity.isError}
        onRetry={() => void activity.refetch()}
        selectedTx={tx}
        onSelectTx={(txid) => void setQuery({ tx: txid })}
        receiveAction={<ReceiveDialog onViewTransaction={viewTransaction} />}
      />
    </>
  );
}
