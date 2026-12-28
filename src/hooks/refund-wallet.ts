"use client";

import { useEffect, useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { InMemoryWalletRepository, SingleKey, Wallet } from "@arkade-os/sdk";

import { WALLET_EXPIRY_WARNING_MS } from "@/hooks/wallet";
import { OPERATOR_URL } from "@/lib/ark/operator";
import { sendFromWallet } from "@/lib/ark/send";
import { SwapContractRepository } from "@/lib/lightning/contracts";

type WalletState = { wallet: Wallet | null; error: boolean };

/**
 * The refund wallet of a receipt: an SDK `Wallet` of the buyer key unlocked from the receipt
 * code. Its coins and history stay in memory; only the covenants of the payment's Lightning swaps are
 * stored (`SwapContractRepository`), so that a reload can still follow them. The wallet is
 * disposed as soon as the key goes away, the component unmounts or the key changes. It is not the
 * global wallet store. Pass `null` while the contract is unverified or does not refund to this key:
 * nothing is started then.
 */
export function useRefundWallet(privateKey: string | null, paymentId: string) {
  const scope = useId();
  const queryClient = useQueryClient();
  const [state, setState] = useState<{ privateKey: string; value: WalletState } | null>(null);

  useEffect(() => {
    if (!privateKey) return;
    let cancelled = false;
    let created: Wallet | null = null;
    Wallet.create({
      identity: SingleKey.fromHex(privateKey),
      service: { operatorUrl: OPERATOR_URL },
      storage: {
        walletRepository: new InMemoryWalletRepository(),
        contractRepository: new SwapContractRepository(paymentId),
      },
    })
      .then((wallet) => {
        if (cancelled) return void wallet.dispose().catch(() => {});
        created = wallet;
        setState({ privateKey, value: { wallet, error: false } });
      })
      .catch(() => {
        if (!cancelled) setState({ privateKey, value: { wallet: null, error: true } });
      });
    return () => {
      cancelled = true;
      queryClient.removeQueries({ queryKey: ["refund-wallet", scope] });
      void created?.dispose().catch(() => {});
      created = null;
      setState(null);
    };
  }, [privateKey, paymentId, scope, queryClient]);

  // A stale state (another key) is never exposed.
  const current = privateKey && state?.privateKey === privateKey ? state.value : null;
  const wallet = current?.wallet ?? null;
  const key = (part: string) => ["refund-wallet", scope, part] as const;

  const balance = useQuery({
    queryKey: key("balance"),
    queryFn: () => wallet!.getBalance(),
    refetchInterval: 30_000,
    enabled: !!wallet,
  });

  const expiring = useQuery({
    queryKey: key("expiring"),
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

  const send = useMutation({
    mutationFn: async (input: { destination: string; amount: number }) => {
      if (!wallet) throw new Error("The refund wallet is not ready yet");
      await sendFromWallet(wallet, input);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["refund-wallet", scope] }),
  });

  const renew = useMutation({
    mutationFn: async () => {
      if (!wallet) throw new Error("The refund wallet is not ready yet");
      return (await wallet.getVtxoManager()).renewVtxos(undefined, {
        thresholdSeconds: WALLET_EXPIRY_WARNING_MS / 1000,
      });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["refund-wallet", scope] }),
  });

  return {
    ready: !!wallet,
    wallet,
    failed: current?.error ?? false,
    balance,
    expiring,
    send: send.mutateAsync,
    sendState: send,
    renew: renew.mutateAsync,
    renewState: renew,
  };
}
