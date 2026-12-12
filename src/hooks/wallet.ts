"use client";

import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ramps, type ArkTransaction } from "@arkade-os/sdk";
import { toast } from "react-toastify";

import { useMerchantKey } from "@/hooks/accounts";
import { parseDestination } from "@/lib/ark/payment-uri";
import { useWalletStore } from "@/stores/wallet";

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
      (await wallet!.getVtxoManager()).renewVtxos(undefined, {
        thresholdSeconds: WALLET_EXPIRY_WARNING_MS / 1000,
      }),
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

/**
 * Sends sats to an Arkade address (off-chain, instant) or to an on-chain address (a collaborative
 * exit: `Ramps.offboard`, settled in a batch). A BIP21 URI goes off-chain when it carries an Ark
 * address, on-chain otherwise.
 */
export function useSendPayment() {
  const wallet = useWalletStore((s) => s.wallet);
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["wallet", "send"],
    mutationFn: async ({ destination, amount }: { destination: string; amount: number }) => {
      if (!wallet) throw new Error("The wallet is not ready yet");
      const parsed = parseDestination(destination);
      if (!parsed) throw new Error("Address not recognized");
      const sats = parsed.amount ?? amount;
      if (!Number.isSafeInteger(sats) || sats <= 0) throw new Error("Enter an amount in sats");

      if (parsed.arkAddress) {
        await wallet.send({ address: parsed.arkAddress, amount: sats });
        return;
      }
      const info = await wallet.getOperatorInfo();
      await new Ramps(wallet).offboard(parsed.onchainAddress!, info.fees, BigInt(sats));
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["wallet"] }),
  });
}
