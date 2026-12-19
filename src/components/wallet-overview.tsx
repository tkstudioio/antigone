"use client";

import {
  ArrowDownLeft,
  ArrowUpRight,
  CloudOff,
  ExternalLink,
  KeyRound,
  RefreshCw,
  TimerReset,
  WalletCards,
} from "lucide-react";
import type { ArkTransaction } from "@arkade-os/sdk";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Amount,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@tkstudio/design-system";

import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/page-header";
import { ReceiveDialog } from "@/components/receive-dialog";
import { SendDialog } from "@/components/send-dialog";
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
    <TableRow>
      <TableCell className="pl-5">
        <div className="flex items-center gap-3">
          <span
            aria-hidden
            className={cn(
              "flex size-8 shrink-0 items-center justify-center rounded-md [&_svg]:size-4",
              received ? "bg-positive/10 text-positive-text" : "bg-muted text-muted-foreground"
            )}
          >
            {received ? <ArrowDownLeft /> : <ArrowUpRight />}
          </span>
          <span className="font-sans-medium text-foreground">{received ? "Received" : "Sent"}</span>
          {id && (
            <Badge variant="outline" action="muted">
              {id.kind}
            </Badge>
          )}
        </div>
      </TableCell>
      <TableCell className="max-w-48">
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
      </TableCell>
      <TableCell className="whitespace-nowrap text-muted-foreground tabular-nums">
        {new Date(tx.createdAt).toLocaleString("en-GB", {
          dateStyle: "short",
          timeStyle: "short",
        })}
      </TableCell>
      <TableCell
        align="right"
        className={cn(
          "pr-5 font-sans-medium whitespace-nowrap tabular-nums",
          received ? "text-positive-text" : "text-foreground"
        )}
      >
        {received ? "+" : "−"}
        {formatPrice(tx.amount)}
      </TableCell>
    </TableRow>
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
    <Alert action="warning" icon={<TimerReset />}>
      <AlertTitle>
        {formatPrice(data.value)} in {data.count} {data.count === 1 ? "coin" : "coins"} close to
        expiry
      </AlertTitle>
      <AlertDescription>
        <div className="flex flex-col gap-3">
          <p>
            {data.earliest
              ? `The first expires ${data.earliest.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}. `
              : ""}
            Coins are renewed automatically while this app is open with your key unlocked; renew
            them now if you will not be back before then.
          </p>
          <Button
            size="sm"
            action="warning"
            variant="outline"
            className="self-start"
            loading={renew.isPending}
            onClick={() => renew.mutate()}
          >
            {!renew.isPending && <RefreshCw />}
            {renew.isPending ? "Waiting for the next batch…" : "Renew now"}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

function StatRow({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="flex min-w-0 flex-col">
        <dt className="text-sm text-foreground">{label}</dt>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </div>
      <dd className="font-sans-medium whitespace-nowrap text-foreground tabular-nums">
        {children}
      </dd>
    </div>
  );
}

const DESCRIPTION = "Your own Bitcoin wallet on Arkade: payouts and refunds land here.";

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
      <>
        <PageHeader title="Wallet" description={DESCRIPTION} />
        <Alert action="warning" icon={<KeyRound />}>
          <AlertTitle>Unlock your key</AlertTitle>
          <AlertDescription>Enter your passphrase to open your wallet.</AlertDescription>
        </Alert>
      </>
    );
  }
  if (!wallet) {
    return (
      <>
        <PageHeader title="Wallet" description={DESCRIPTION} />
        <Alert action="muted" icon={<CloudOff />}>
          <AlertTitle>Connecting to the Arkade operator…</AlertTitle>
          <AlertDescription>
            If this does not clear, the operator is unreachable; the wallet retries by itself.
          </AlertDescription>
        </Alert>
        <Skeleton className="h-48 w-full" />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Wallet"
        description={DESCRIPTION}
        actions={
          <>
            <ReceiveDialog />
            <SendDialog />
          </>
        }
      />
      <ExpiringCoinsAlert />

      <Card>
        <CardHeader>
          <CardDescription>Total balance</CardDescription>
          {balance.isLoading ? (
            <Skeleton className="h-9 w-56" />
          ) : (
            <Amount>{formatPrice(balance.data?.total ?? 0)}</Amount>
          )}
        </CardHeader>
        <CardContent>
          {balance.isError ? (
            <Alert action="negative">
              <AlertTitle>Unable to load the balance</AlertTitle>
              <AlertDescription>It refreshes by itself; reload if it does not.</AlertDescription>
            </Alert>
          ) : (
            <dl className="flex flex-col divide-y divide-border">
              <StatRow label="Available" hint="Ready to send">
                {balance.isLoading ? "…" : formatPrice(balance.data?.available ?? 0)}
              </StatRow>
              <StatRow label="Onboarding" hint="On-chain, not yet usable">
                {balance.isLoading ? "…" : formatPrice(balance.data?.boarding.total ?? 0)}
              </StatRow>
            </dl>
          )}
        </CardContent>
      </Card>

      <Card size="sm" className="gap-0 py-0">
        <CardHeader className="border-b border-border py-4">
          <CardTitle>Transactions</CardTitle>
        </CardHeader>
        {txs.isLoading ? (
          <div className="flex flex-col gap-3 p-5" aria-hidden>
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        ) : txs.isError ? (
          <div className="p-5">
            <Alert action="negative">
              <AlertTitle>Unable to load transactions</AlertTitle>
              <AlertDescription>It refreshes by itself; reload if it does not.</AlertDescription>
            </Alert>
          </div>
        ) : !txs.data?.length ? (
          <EmptyState
            icon={<WalletCards />}
            title="No transactions yet"
            description="Use Receive to fund your wallet; payouts and refunds land here too."
          />
        ) : (
          <Table aria-label="Transactions">
            <TableHeader>
              <TableRow>
                <TableHead className="pl-5">Type</TableHead>
                <TableHead>Transaction</TableHead>
                <TableHead>Date</TableHead>
                <TableHead align="right" className="pr-5">
                  Amount
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {txs.data.map((tx, i) => (
                <TxRow key={txId(tx)?.id ?? i} tx={tx} />
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </>
  );
}
