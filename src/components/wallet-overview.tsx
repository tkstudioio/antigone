"use client";

import {
  ArrowDownLeft,
  ArrowUpRight,
  CloudOff,
  ExternalLink,
  Loader2,
  RefreshCw,
  TimerReset,
} from "lucide-react";
import type { ArkTransaction } from "@arkade-os/sdk";

import { ReceiveDialog } from "@/components/receive-dialog";
import { SendDialog } from "@/components/send-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useMerchantKey } from "@/hooks/accounts";
import {
  useRenewWalletCoins,
  useWalletBalance,
  useWalletExpiringCoins,
  useWalletTransactions,
} from "@/hooks/wallet";
import { cn, formatPrice } from "@/lib/utils";
import { useWalletStore } from "@/stores/wallet";

function txId(tx: ArkTransaction): { id: string; kind: "ark" | "commitment" | "boarding" } | null {
  if (tx.key.arkTxid) return { id: tx.key.arkTxid, kind: "ark" };
  if (tx.key.commitmentTxid) return { id: tx.key.commitmentTxid, kind: "commitment" };
  if (tx.key.boardingTxid) return { id: tx.key.boardingTxid, kind: "boarding" };
  return null;
}

function TxRow({ tx }: { tx: ArkTransaction }) {
  const received = (tx.type as string) === "RECEIVED";
  const id = txId(tx);
  // Boarding transactions are on the Bitcoin chain; the others live on the Arkade explorer.
  const href = id
    ? id.kind === "boarding"
      ? `https://mutinynet.com/tx/${id.id}`
      : `https://explorer.mutinynet.arkade.sh/tx/${id.id}`
    : null;

  return (
    <li className="flex items-center gap-4 p-4">
      <span
        aria-hidden
        className={cn(
          "flex size-10 shrink-0 items-center justify-center rounded-md [&_svg]:size-5",
          received ? "bg-positive/15 text-positive" : "bg-muted text-muted-foreground"
        )}
      >
        {received ? <ArrowDownLeft /> : <ArrowUpRight />}
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{received ? "Received" : "Sent"}</span>
          {id && (
            <Badge action="muted" variant="outline" className="font-mono text-xs">
              {id.kind}
            </Badge>
          )}
        </div>
        {id && href && (
          <a
            target="_blank"
            rel="noopener noreferrer"
            href={href}
            className="flex min-w-0 items-center gap-1 font-mono text-xs text-muted-foreground hover:text-foreground hover:underline"
          >
            <span className="truncate">{id.id}</span>
            <ExternalLink className="size-3 shrink-0" aria-hidden />
            <span className="sr-only">(opens the explorer in a new tab)</span>
          </a>
        )}
      </div>
      <div className="shrink-0 space-y-1 text-right">
        <p className={cn("font-semibold tabular-nums", received && "text-positive")}>
          {received ? "+" : "−"}
          {formatPrice(tx.amount)}
        </p>
        <p className="text-xs text-muted-foreground tabular-nums">
          {new Date(tx.createdAt).toLocaleString("en-GB", {
            dateStyle: "short",
            timeStyle: "short",
          })}
        </p>
      </div>
    </li>
  );
}

/**
 * Warns about wallet coins close to their batch expiry: a coin the operator sweeps at expiry needs a
 * batch swap to recover. The SDK renews them in the background while this app is open with the key
 * unlocked; the button does it now.
 */
function ExpiringCoinsAlert() {
  const expiring = useWalletExpiringCoins();
  const renew = useRenewWalletCoins();
  const data = expiring.data;
  if (!data || data.count === 0) return null;
  return (
    <Alert action="negative">
      <TimerReset />
      <AlertTitle>
        {formatPrice(data.value)} in {data.count} {data.count === 1 ? "coin" : "coins"} close to
        expiry
      </AlertTitle>
      <AlertDescription className="space-y-3">
        <p>
          {data.earliest
            ? `The first expires ${data.earliest.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}. `
            : ""}
          Coins are renewed automatically while this app is open with your key unlocked; renew them
          now if you will not be back before then.
        </p>
        <Button
          size="sm"
          action="warning"
          variant="outline"
          disabled={renew.isPending}
          onClick={() => renew.mutate()}
        >
          {renew.isPending ? <Loader2 className="animate-spin" /> : <RefreshCw />}
          {renew.isPending ? "Waiting for the next batch…" : "Renew now"}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/**
 * Balance, Send / Receive and the transaction history of the wallet of the unlocked key. The same
 * key signs in, receives payouts and refunds, and owns this wallet; it works for merchants and the
 * admin alike.
 */
export function WalletOverview() {
  const key = useMerchantKey();
  const wallet = useWalletStore((s) => s.wallet);
  const balance = useWalletBalance();
  const txs = useWalletTransactions();

  if (!key) {
    return (
      <Alert action="muted">
        <AlertTitle>Unlock your key</AlertTitle>
        <AlertDescription>Enter your passphrase to open your wallet.</AlertDescription>
      </Alert>
    );
  }
  if (!wallet) {
    return (
      <Alert action="muted">
        <CloudOff />
        <AlertTitle>Connecting to the Arkade operator…</AlertTitle>
        <AlertDescription>
          If this does not clear, the operator is unreachable; the wallet retries by itself.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <>
      <ExpiringCoinsAlert />
      <Card className="space-y-0 p-6">
        <div className="flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-2">
            <p className="font-mono text-xs tracking-widest text-muted-foreground uppercase">
              Available balance
            </p>
            {balance.isLoading ? (
              <Skeleton className="h-12 w-56" />
            ) : (
              <p className="text-4xl font-bold tabular-nums sm:text-5xl">
                {formatPrice(balance.data?.available ?? 0)}
              </p>
            )}
          </div>
          <div className="flex w-full gap-2 sm:w-auto">
            <ReceiveDialog />
            <SendDialog />
          </div>
        </div>
        {balance.isError ? (
          <p className="mt-6 border-t pt-6 text-sm text-destructive">Unable to load the balance.</p>
        ) : (
          <dl className="mt-6 grid grid-cols-2 gap-4 border-t pt-6 text-sm">
            <div className="space-y-1">
              <dt className="text-muted-foreground">Onboarding (on-chain, not yet usable)</dt>
              <dd className="font-medium tabular-nums">
                {formatPrice(balance.data?.boarding.total ?? 0)}
              </dd>
            </div>
            <div className="space-y-1">
              <dt className="text-muted-foreground">Total</dt>
              <dd className="font-semibold tabular-nums">
                {formatPrice(balance.data?.total ?? 0)}
              </dd>
            </div>
          </dl>
        )}
      </Card>

      <section aria-labelledby="wallet-tx-heading" className="space-y-4">
        <h2 id="wallet-tx-heading" className="text-xl font-semibold">
          Transactions
        </h2>
        {txs.isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : txs.isError ? (
          <p className="text-sm text-destructive">Unable to load transactions.</p>
        ) : !txs.data?.length ? (
          <p className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground">
            No transactions yet. Use Receive to fund your wallet; payouts and refunds land here too.
          </p>
        ) : (
          <Card className="space-y-0 py-0">
            <ul className="divide-y">
              {txs.data.map((tx, i) => (
                <TxRow key={txId(tx)?.id ?? i} tx={tx} />
              ))}
            </ul>
          </Card>
        )}
      </section>
    </>
  );
}
