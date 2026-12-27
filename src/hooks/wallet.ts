"use client";

import { useEffect, useMemo } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ArkTransaction } from "@arkade-os/sdk";
import { toast } from "@tkstudio/design-system";

import { useAccountsList, useMerchantKey } from "@/hooks/accounts";
import { arkadeAddressForPubkey } from "@/lib/ark/address";
import { sendFromWallet } from "@/lib/ark/send";
import { lightningMoves } from "@/lib/lightning/wallet-swaps";
import { useWalletSwaps } from "@/hooks/wallet-lightning";
import { backend } from "@/lib/backend";
import {
  activityTxids,
  classifyHistory,
  type Activity,
  type ActivityPayment,
} from "@/lib/wallet/activity";
import type { DestinationContext, ResolvedDestination } from "@/lib/wallet/destination";
import { appendSendLog, browserStorage, readSendLog } from "@/lib/wallet/send-log";
import { WALLET_LOOKUP_MAX_TXIDS } from "@/validators/wallet";
import { trackWalletWork, useWalletStore } from "@/stores/wallet";

const walletKey = (pubkey: string | undefined, part: string) => ["wallet", pubkey, part] as const;

/**
 * Keeps the wallet in step with the unlocked key: builds it when a key is unlocked (retrying with
 * backoff while the operator is unreachable) and drops it when the key goes away (sign out).
 * Mounted once, in `AppProviders`.
 */
export function useWalletAutoInit() {
  const key = useMerchantKey();
  const init = useWalletStore((s) => s.init);
  const clear = useWalletStore((s) => s.clear);
  const privateKey = key?.privateKey;
  const pubkey = key?.pubkey;

  useEffect(() => {
    if (!privateKey || !pubkey) return clear();
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 5_000;
    const attempt = async () => {
      if (await init(privateKey, pubkey)) return;
      if (cancelled) return;
      timer = setTimeout(attempt, delay);
      delay = Math.min(delay * 2, 30_000);
    };
    void attempt();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [privateKey, pubkey, init, clear]);
}

/** Refreshes the wallet queries the moment the operator reports incoming funds. */
export function useWalletNotifications() {
  const wallet = useWalletStore((s) => s.wallet);
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!wallet) return;
    let cancelled = false;
    let stop: (() => void) | undefined;
    wallet
      .notifyIncomingFunds(() => void queryClient.invalidateQueries({ queryKey: ["wallet"] }))
      .then((unsubscribe) => (cancelled ? unsubscribe() : (stop = unsubscribe)))
      // The polling intervals below stay as the fallback.
      .catch(() => {});
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [wallet, queryClient]);
}

export function useWalletBalance() {
  const { wallet, pubkey } = useWalletStore();
  return useQuery({
    queryKey: walletKey(pubkey, "balance"),
    queryFn: () => wallet!.getBalance(),
    refetchInterval: 30_000,
    enabled: !!wallet,
  });
}

/**
 * How close to their batch expiry wallet coins must be to warn about them (and to renew them from
 * the button). A payout inherits the batch expiry of the contract coin it came from, so it can
 * arrive with little time left; the SDK renews coins in the background (same 3-day threshold), but
 * only while a page with the key unlocked is open.
 */
export const WALLET_EXPIRY_WARNING_MS = 3 * 24 * 60 * 60 * 1000;

/** Wallet coins within {@link WALLET_EXPIRY_WARNING_MS} of their batch expiry. */
export function useWalletExpiringCoins() {
  const { wallet, pubkey } = useWalletStore();
  return useQuery({
    queryKey: walletKey(pubkey, "expiring"),
    queryFn: async () => {
      const coins = await (
        await wallet!.getVtxoManager()
      ).getExpiringVtxos(WALLET_EXPIRY_WARNING_MS);
      const expiries = coins.flatMap((c) => (c.expiresAt ? [c.expiresAt.getTime()] : []));
      return {
        count: coins.length,
        value: coins.reduce((sum, c) => sum + c.value, 0),
        earliest: expiries.length ? new Date(Math.min(...expiries)) : null,
      };
    },
    refetchInterval: 60_000,
    enabled: !!wallet,
  });
}

/**
 * Renews the expiring wallet coins now: one intent that settles them into a fresh batch (waits for
 * the operator's next batch). The same thing the SDK does in the background while the page is open.
 */
export function useRenewWalletCoins() {
  const wallet = useWalletStore((s) => s.wallet);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      trackWalletWork(
        (await wallet!.getVtxoManager()).renewVtxos(undefined, {
          thresholdSeconds: WALLET_EXPIRY_WARNING_MS / 1000,
        })
      ),
    onSuccess: async () => {
      toast.success("Coins renewed into a fresh batch");
      await queryClient.invalidateQueries({ queryKey: ["wallet"] });
    },
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : "Could not renew the wallet coins"),
  });
}

export function useWalletTransactions() {
  const { wallet, pubkey } = useWalletStore();
  return useQuery<ArkTransaction[]>({
    queryKey: walletKey(pubkey, "transactions"),
    queryFn: () => wallet!.getTransactionHistory(),
    refetchInterval: 10_000,
    enabled: !!wallet,
  });
}

/** Accounts saved on this device with their Arkade address, derived from their pubkeys. */
export function useLocalAccountAddresses() {
  const { wallet, pubkey } = useWalletStore();
  const accounts = useAccountsList();
  const accountsKey = accounts.map((a) => a.pubkey).join(",");
  return useQuery({
    queryKey: walletKey(pubkey, `local-addresses:${accountsKey}`),
    queryFn: async () => {
      // Public data only: no account is unlocked to derive its address.
      const info = await wallet!.getOperatorInfo();
      return accounts.map((a) => ({
        pubkey: a.pubkey,
        username: a.username,
        address: arkadeAddressForPubkey(a.pubkey, info),
      }));
    },
    staleTime: Infinity,
    enabled: !!wallet,
  });
}

/** What the send dialog needs to tell an own address from an external one. */
export function useDestinationContext(): DestinationContext | null {
  const key = useMerchantKey();
  const addresses = useWalletStore((s) => s.addresses);
  const accounts = useLocalAccountAddresses();
  return useMemo(
    () =>
      key
        ? {
            ownPubkey: key.pubkey,
            ownAddresses: {
              offchain: addresses?.offchainAddress,
              boarding: addresses?.boardingAddress,
            },
            accounts: accounts.data ?? [],
          }
        : null,
    [key, addresses, accounts.data]
  );
}

type PaymentLookupRow = ActivityPayment & { txid: string };

/** Which of the wallet's transactions belong to one of the merchant's payments. */
function useWalletPaymentLookup(txids: string[], enabled: boolean) {
  const pubkey = useWalletStore((s) => s.pubkey);
  const wanted = txids.slice(0, WALLET_LOOKUP_MAX_TXIDS);
  return useQuery({
    queryKey: walletKey(pubkey, `payments:${wanted.join(",")}`),
    queryFn: async () =>
      (
        await backend.get<{ data: PaymentLookupRow[] }>("/merchant/wallet/payments", {
          params: { txids: wanted.join(",") },
        })
      ).data.data,
    enabled: enabled && wanted.length > 0,
    // A payout can show up before the watcher records its txid on the payment.
    refetchInterval: 30_000,
    placeholderData: keepPreviousData,
  });
}

/**
 * The wallet history, classified: payouts linked to their payment, sends labelled with where they
 * went (local send log) and the rest as plain transfers. `lookupPayments` is off for the admin
 * wallet, which has no payments of its own: fee income stays "Received".
 */
export function useWalletActivity({ lookupPayments }: { lookupPayments: boolean }) {
  const key = useMerchantKey();
  const pubkey = key?.pubkey;
  const txs = useWalletTransactions();
  const accounts = useAccountsList();
  const sendLog = useQuery({
    queryKey: walletKey(pubkey, "send-log"),
    queryFn: () => readSendLog(browserStorage(), pubkey!),
    enabled: !!pubkey,
  });
  const txids = useMemo(() => [...new Set((txs.data ?? []).flatMap(activityTxids))], [txs.data]);
  const lookup = useWalletPaymentLookup(txids, lookupPayments);
  const swaps = useWalletSwaps();

  const activities: Activity[] = useMemo(() => {
    if (!txs.data) return [];
    return classifyHistory(txs.data, {
      ownPubkey: pubkey,
      sendLog: sendLog.data ?? [],
      lightning: lightningMoves(swaps.data ?? []),
      accountNames: new Map(accounts.map((a) => [a.pubkey, a.username])),
      payments: new Map((lookup.data ?? []).map((row) => [row.txid, row])),
    });
  }, [txs.data, sendLog.data, accounts, lookup.data, swaps.data, pubkey]);

  return {
    activities,
    isLoading: txs.isLoading,
    isError: txs.isError,
    refetch: txs.refetch,
  };
}

export type SendResult = {
  txid: string;
  amount: number;
  destination: ResolvedDestination;
};

/**
 * Sends sats to an Arkade address (off-chain, instant) or to an on-chain address (a collaborative
 * exit: `Ramps.offboard`, settled in a batch). A BIP21 URI goes off-chain when it carries an Ark
 * address, on-chain otherwise. The destination is written to the local send log so the history can
 * say where the money went (the SDK only knows the net effect).
 */
export function useSendPayment() {
  const wallet = useWalletStore((s) => s.wallet);
  const key = useMerchantKey();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["wallet", "send"],
    mutationFn: async (input: {
      destination: ResolvedDestination;
      amount: number;
    }): Promise<SendResult> => {
      if (!wallet || !key) throw new Error("The wallet is not ready yet");
      const { destination } = input;
      const txid = await trackWalletWork(
        sendFromWallet(wallet, {
          destination: destination.address,
          amount: input.amount,
        })
      );
      const storage = browserStorage();
      const createdAt = Date.now();
      appendSendLog(storage, key.pubkey, {
        txid,
        destination: destination.address,
        kind: destination.kind,
        toAccountPubkey: destination.toAccountPubkey,
        amount: input.amount,
        createdAt,
      });
      // Tell the receiving account of this device where the funds came from.
      if (destination.kind === "self" && destination.toAccountPubkey !== key.pubkey) {
        if (destination.toAccountPubkey) {
          appendSendLog(storage, destination.toAccountPubkey, {
            txid,
            direction: "in",
            destination: destination.address,
            kind: "self",
            fromAccountPubkey: key.pubkey,
            amount: input.amount,
            createdAt,
          });
        }
      }
      return { txid, amount: input.amount, destination };
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["wallet"] }),
  });
}
