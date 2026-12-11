"use client";

import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ramps, type ArkTransaction } from "@arkade-os/sdk";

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
