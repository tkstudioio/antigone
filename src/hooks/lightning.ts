"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Wallet } from "@arkade-os/sdk";

import { fetchView, viewKey } from "@/hooks/checkout";
import { syncPaymentNow } from "@/lib/sync-payment";
import type { VerifiedPayment } from "@/lib/contract/verify";
import type { SwapClient } from "@/lib/lightning/client";
import { LIGHTNING_ENABLED, sendStoreId } from "@/lib/lightning/config";
import { forwardToContract } from "@/lib/lightning/forward";
import {
  currentSwap,
  isLiveSwap,
  LightningRefused,
  lightningActivity,
  lightningStage,
  maybePaidUntil,
  notResumed,
  toLnSwap,
  type LightningStage,
  type LnSwap,
} from "@/lib/lightning/stage";
import { planSend, toSendSwap, type SendPlan, type SendSwap } from "@/lib/lightning/send";
import { hasLightningRecords, readForward, readSwapRecords } from "@/lib/lightning/store";

const loadClient = () => import("@/lib/lightning/client");
const noop = () => {};

/**
 * Lightning payment of a verified checkout through the buyer's own wallet. Keep it mounted while
 * the payment is unpaid: a paid swap is claimed only while its client is alive.
 */
export function useLightningPayment(input: {
  paymentId: string;
  /** Null disables everything (flag off, not verified, not this key's wallet, not unpaid). */
  verified: VerifiedPayment | null;
  /** The refund wallet's instance (`useRefundWallet(...).wallet`). */
  wallet: Wallet | null;
  walletSats: number | null;
  /** Operator dust. */
  dust: number;
  nowMs: number;
  /**
   * The payment's rate does not verify: no invoice is made and nothing is sent on to the merchant.
   * The client stays, so sats already paid are still collected into the buyer's own wallet.
   */
  held: boolean;
}): {
  stage: LightningStage;
  activity: "none" | "active" | "funds-waiting";
  /** Until when an invoice may have been paid without this page knowing, on each tab. */
  maybePaidUntil: ReturnType<typeof maybePaidUntil>;
  /** Opens the client and quotes the fee: call when the buyer opens the Lightning tab. */
  prepare(): void;
  createInvoice(): void;
  /** The forward to the contract (also "Complete payment"). */
  complete(): void;
  completing: boolean;
} {
  const { paymentId, verified, wallet, walletSats, dust, nowMs, held } = input;
  const enabled = LIGHTNING_ENABLED && verified !== null && wallet !== null;
  const amount = verified?.params.amount ?? 0;
  const queryClient = useQueryClient();

  const clientRef = useRef<Promise<SwapClient> | null>(null);
  const [swaps, setSwaps] = useState<{ wallet: Wallet; byId: Record<string, LnSwap> } | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  const getClient = useCallback((): Promise<SwapClient> => {
    if (clientRef.current) return clientRef.current;
    if (!wallet) return Promise.reject(new Error("No wallet"));
    const opening: Promise<SwapClient> = loadClient()
      .then((lib) => lib.openLightningClient({ wallet, paymentId }))
      .then((client) => {
        // Disposed while opening: the cleanup below disposes it.
        if (clientRef.current !== opening) return client;
        setOpenError(null);
        let resuming = true;
        client.onUpdate(({ swap }) => {
          const next = toLnSwap(swap);
          // Nobody would collect a payment of it: never show its QR again.
          if (resuming && notResumed(swap.outcome)) next.expiresAtMs = 0;
          setSwaps((prev) => ({
            wallet,
            byId: { ...(prev?.wallet === wallet ? prev.byId : {}), [swap.id]: next },
          }));
        });
        resuming = false;
        return client;
      });
    opening.catch(() => {
      if (clientRef.current === opening) clientRef.current = null;
    });
    clientRef.current = opening;
    return opening;
  }, [wallet, paymentId]);

  useEffect(
    () => () => {
      const opened = clientRef.current;
      clientRef.current = null;
      void opened?.then((client) => client[Symbol.asyncDispose]()).catch(noop);
    },
    [wallet, paymentId]
  );

  // Resume after a reload: the client claims a paid swap by itself.
  const hasRecords = enabled && hasLightningRecords(paymentId);
  useEffect(() => {
    if (!hasRecords) return;
    getClient().catch((error: Error) => setOpenError(error.message));
  }, [hasRecords, getClient]);

  const quote = useMutation({
    mutationKey: ["lightning", paymentId, "quote"],
    mutationFn: async () => (await loadClient()).quoteLightning(await getClient(), amount),
  });
  const create = useMutation({
    mutationKey: ["lightning", paymentId, "create"],
    mutationFn: async () => {
      await (await loadClient()).createInvoice(await getClient(), amount);
    },
  });
  const forward = useMutation({
    mutationKey: ["lightning", paymentId, "forward"],
    mutationFn: async () => {
      if (!verified || !wallet) throw new Error("The payment is not verified");
      const view = await queryClient.fetchQuery({
        queryKey: viewKey(paymentId),
        queryFn: () => fetchView(paymentId),
        staleTime: 0,
      });
      if (view.limited) throw new Error("The payment could not be read again: try later");
      const nowSec = Math.floor(Date.now() / 1000);
      return forwardToContract({ wallet, paymentId, verified, view, nowSec, dust });
    },
    onSuccess: async (result) => {
      if (result.kind === "sent") {
        await syncPaymentNow(paymentId);
      }
      queryClient.invalidateQueries({ queryKey: viewKey(paymentId) });
      queryClient.invalidateQueries({ queryKey: ["refund-wallet"] });
    },
  });

  const known = enabled && swaps?.wallet === wallet ? Object.values(swaps.byId) : [];
  const current = currentSwap(known, amount);
  const live = isLiveSwap(current, nowMs);
  // From the storage, so that it holds also while the client or the wallet cannot be opened.
  const paidUntil =
    LIGHTNING_ENABLED && verified
      ? maybePaidUntil(readSwapRecords(paymentId), live ? current!.id : null, nowMs)
      : { arkade: null, lightning: null };
  const sent =
    forward.data?.kind === "sent" ? forward.data : enabled ? readForward(paymentId) : null;
  // A failed forward always shows; a failed quote or invoice only when no swap is running.
  const forwardProblem = forward.data?.kind === "refused" || forward.error !== null;
  const problem = forward.error ?? (live ? null : (create.error ?? quote.error));
  const refusal =
    forward.data?.kind === "refused"
      ? forward.data.reason
      : problem instanceof LightningRefused
        ? problem.reason
        : null;

  const stage: LightningStage = enabled
    ? lightningStage({
        action: forward.isPending
          ? "forwarding"
          : create.isPending
            ? "creating"
            : quote.isPending
              ? "quoting"
              : "none",
        quote: quote.data ?? null,
        error: problem?.message ?? (live ? null : openError),
        refusal,
        swap: current,
        forward: sent,
        walletSats,
        amount,
        nowMs,
      })
    : { kind: "idle" };

  const claimed = current?.outcome === "claimed";
  useEffect(() => {
    if (claimed) queryClient.invalidateQueries({ queryKey: ["refund-wallet"] });
  }, [claimed, queryClient]);

  // Forward by itself, once per mount, only in the browser that started the swap, and once the
  // wallet shows the coin (the claim can be ahead of the balance).
  const autoForwarded = useRef(false);
  const autoReady =
    !held && hasRecords && stage.kind === "claimed" && walletSats !== null && walletSats >= amount;
  const { mutate: runForward } = forward;
  useEffect(() => {
    if (!autoReady || autoForwarded.current) return;
    autoForwarded.current = true;
    runForward();
  }, [autoReady, runForward]);

  if (!enabled) {
    return {
      stage,
      activity: paidUntil.lightning === null ? "none" : "active",
      maybePaidUntil: paidUntil,
      prepare: noop,
      createInvoice: noop,
      complete: noop,
      completing: false,
    };
  }
  const running = lightningActivity(stage);
  return {
    stage,
    maybePaidUntil: paidUntil,
    // The received sats still wait after a failed forward.
    // Also without a swap here (another device): the balance says the sats are in the wallet.
    activity:
      forwardProblem && (claimed || (walletSats ?? 0) >= amount)
        ? "funds-waiting"
        : running === "none" && paidUntil.lightning !== null
          ? "active"
          : running,
    prepare: () => {
      if (held || quote.isPending || create.isPending) return;
      create.reset();
      forward.reset();
      quote.mutate();
    },
    createInvoice: () => {
      if (held || create.isPending || live) return;
      quote.reset();
      forward.reset();
      if (openError && hasRecords) {
        // The stored swaps come first: one of them may be paid.
        create.reset();
        setOpenError(null);
        getClient().catch((error: Error) => setOpenError(error.message));
        return;
      }
      create.mutate();
    },
    complete: () => {
      if (!held && !forward.isPending) forward.mutate();
    },
    completing: forward.isPending,
  };
}

type SendQuote = Awaited<ReturnType<Awaited<ReturnType<typeof loadClient>>["quoteSend"]>>;
export type LightningSendPlan = SendPlan<SendQuote>;

/**
 * Sends the refund wallet's sats to a Lightning invoice or address. The swap records live in
 * localStorage (`ln:<paymentId>:send`): a send that never completes comes back only through a
 * client reopened over them, so the hook reopens it whenever records exist.
 */
export function useLightningSend(input: {
  paymentId: string;
  /** The refund wallet's instance (`useRefundWallet(...).wallet`). */
  wallet: Wallet | null;
  /** The wallet's spendable sats. */
  balance: number;
}) {
  const { paymentId, wallet, balance } = input;
  const storeId = sendStoreId(paymentId);
  const enabled = LIGHTNING_ENABLED && wallet !== null;
  const queryClient = useQueryClient();

  const clientRef = useRef<Promise<SwapClient> | null>(null);
  const [swaps, setSwaps] = useState<{ wallet: Wallet; byId: Record<string, SendSwap> } | null>(
    null
  );
  const [openError, setOpenError] = useState<string | null>(null);

  const getClient = useCallback((): Promise<SwapClient> => {
    if (clientRef.current) return clientRef.current;
    if (!wallet) return Promise.reject(new Error("No wallet"));
    const opening: Promise<SwapClient> = loadClient()
      .then((lib) => lib.openLightningClient({ wallet, paymentId: storeId }))
      .then((client) => {
        // Disposed while opening: the cleanup below disposes it.
        if (clientRef.current !== opening) return client;
        setOpenError(null);
        let resuming = true;
        client.onUpdate(({ swap }) => {
          const send = toSendSwap(swap);
          if (!send) return;
          send.lost = resuming && notResumed(swap.outcome);
          setSwaps((prev) => ({
            wallet,
            byId: { ...(prev?.wallet === wallet ? prev.byId : {}), [send.id]: send },
          }));
        });
        resuming = false;
        return client;
      });
    opening.catch(() => {
      if (clientRef.current === opening) clientRef.current = null;
    });
    clientRef.current = opening;
    return opening;
  }, [wallet, storeId]);

  useEffect(
    () => () => {
      const opened = clientRef.current;
      clientRef.current = null;
      void opened?.then((client) => client[Symbol.asyncDispose]()).catch(noop);
    },
    [wallet, storeId]
  );

  // Resume after a reload: the client takes back a send that never completed.
  const hasRecords = enabled && hasLightningRecords(storeId);
  useEffect(() => {
    if (!hasRecords) return;
    getClient().catch((error: Error) => setOpenError(error.message));
  }, [hasRecords, getClient]);

  const review = useMutation({
    mutationKey: ["lightning", paymentId, "send-review"],
    mutationFn: async (text: string): Promise<LightningSendPlan> => {
      const [lib, client] = await Promise.all([loadClient(), getClient()]);
      return planSend({
        text,
        balance,
        nowSec: Math.floor(Date.now() / 1000),
        price: (bolt11) => lib.quoteSend(client, bolt11),
      });
    },
  });
  const send = useMutation({
    mutationKey: ["lightning", paymentId, "send"],
    mutationFn: async (plan: LightningSendPlan) =>
      (await loadClient()).acceptSend(await getClient(), plan.quote),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["refund-wallet"] }),
  });

  const list = enabled && swaps?.wallet === wallet ? Object.values(swaps.byId) : [];
  // The balance moves when a send is funded, paid or comes back.
  const outcomes = list.map((swap) => `${swap.id}:${swap.outcome}`).join(" ");
  useEffect(() => {
    if (outcomes) queryClient.invalidateQueries({ queryKey: ["refund-wallet"] });
  }, [outcomes, queryClient]);

  return {
    enabled,
    /** Newest first. */
    swaps: list.sort((a, b) => b.createdAtSec - a.createdAtSec),
    /** The stored sends could not be reopened (their sats cannot come back until they are). */
    openError: hasRecords ? openError : null,
    review,
    send,
  };
}
