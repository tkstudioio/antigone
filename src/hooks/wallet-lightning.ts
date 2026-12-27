"use client";

import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@tkstudio/design-system";

import { holdIdleLock } from "@/lib/auth/idle-lock";
import type { SwapClient } from "@/lib/lightning/client";
import { LIGHTNING_ENABLED } from "@/lib/lightning/config";
import { invoiceSats } from "@/lib/lightning/guards";
import { withLock } from "@/lib/lightning/lock";
import { LightningSendError, planSend, type SendPlan } from "@/lib/lightning/send";
import { startLightningSession } from "@/lib/lightning/session";
import {
  openSwaps,
  paymentConflict,
  walletLightningName,
  type WalletSwap,
} from "@/lib/lightning/wallet-swaps";
import { appendSendLog, browserStorage } from "@/lib/wallet/send-log";
import { useLightningStore } from "@/stores/lightning";
import { onWalletTeardown, trackWalletWork, useWalletStore } from "@/stores/wallet";

const loadClient = () => import("@/lib/lightning/client");
/** Held while a swap is created or funded, and while a client opens. */
const writeLock = (pubkey: string) => `${walletLightningName(pubkey)}-write`;
/** Past its expiry an invoice paid at the last moment is still being claimed. */
const CLAIM_MARGIN_MS = 2 * 60_000;
const swapsKey = (pubkey: string | undefined) => ["wallet", pubkey, "lightning"] as const;

/**
 * Runs the account's Lightning swaps while its key is unlocked, on every page: it claims what was
 * paid to the wallet and takes back a send that did not go through. Mounted once, in `AppProviders`.
 */
export function useLightningRuntime() {
  const wallet = useWalletStore((s) => s.wallet);
  const pubkey = useWalletStore((s) => s.pubkey);
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!LIGHTNING_ENABLED || !wallet || !pubkey) return;
    let ended = false;
    const session = startLightningSession<SwapClient>({
      name: walletLightningName(pubkey),
      open: async () => {
        const lib = await loadClient();
        // A client follows the swaps stored when it opens: let one being created be stored first.
        const client = await withLock(writeLock(pubkey), () =>
          lib.openWalletLightningClient(wallet, pubkey)
        );
        if (!ended) useLightningStore.setState({ client });
        client.onUpdate(() => {
          // A swap moves the balance and the history as well.
          if (!ended) void queryClient.invalidateQueries({ queryKey: ["wallet", pubkey] });
        });
        return client;
      },
      onError: (message) => {
        if (!ended) useLightningStore.setState({ error: message ?? undefined });
      },
    });
    useLightningStore.setState({ session, pubkey, client: undefined, error: undefined });
    // A dropped wallet waits for this, a claim in flight included, before it is disposed.
    const forget = onWalletTeardown(() => session.stop());
    return () => {
      ended = true;
      forget();
      useLightningStore.setState({
        session: undefined,
        pubkey: undefined,
        client: undefined,
        error: undefined,
      });
      void session.stop();
    };
  }, [wallet, pubkey, queryClient]);
}

/** Every Lightning swap of the unlocked account. Empty with Lightning off. */
export function useWalletSwaps() {
  const { session, pubkey, client } = useLightningStore();
  return useQuery({
    queryKey: swapsKey(pubkey),
    queryFn: async () => (await loadClient()).readWalletSwaps(pubkey!, client ?? null),
    enabled: !!session,
    // Another tab may be the one running the swaps: storage is how this one learns about them.
    refetchInterval: (query) =>
      openSwaps(query.state.data ?? [], Math.floor(Date.now() / 1000)).length > 0 ? 3_000 : 15_000,
  });
}

function requireSession() {
  const { session, pubkey } = useLightningStore.getState();
  if (!session || !pubkey) throw new LightningSendError("The wallet is not ready yet");
  return { session, pubkey };
}

type SendQuote = Awaited<ReturnType<Awaited<ReturnType<typeof loadClient>>["quoteSend"]>>;
/** `client`: only the client that quoted can pay at that price. */
export type WalletLightningPlan = SendPlan<SendQuote> & { client: SwapClient };

/** Prices a Lightning payment for review. Moves nothing. */
export function useReviewLightning() {
  return useMutation({
    mutationKey: ["wallet", "lightning", "review"],
    mutationFn: async (input: {
      text: string;
      /** For a Lightning address; an invoice states its own. */
      sats?: number;
      balance: number;
    }): Promise<WalletLightningPlan> => {
      const { session, pubkey } = requireSession();
      const [lib, client] = await Promise.all([loadClient(), session.client()]);
      const plan = await planSend({
        ...input,
        nowSec: Math.floor(Date.now() / 1000),
        price: async (bolt11) => {
          // Before the solver sees the invoice.
          const conflict = paymentConflict(await lib.readWalletSwaps(pubkey, client), bolt11);
          if (conflict) throw new LightningSendError(conflict);
          return lib.quoteSend(client, bolt11);
        },
      });
      return { ...plan, client };
    },
  });
}

/** Pays a reviewed plan at exactly its price. Resolves to the swap's id once the sats have left. */
export function usePayLightning() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["wallet", "lightning", "pay"],
    mutationFn: async (plan: WalletLightningPlan): Promise<string> => {
      const { session, pubkey } = requireSession();
      const lib = await loadClient();
      const client = await session.client();
      if (client !== plan.client) {
        throw new LightningSendError("The price is no longer valid. Review it again.");
      }
      // One payment at a time: the check and the new record must not interleave with another tab's.
      return withLock(writeLock(pubkey), async () => {
        const conflict = paymentConflict(await lib.readWalletSwaps(pubkey, client), plan.bolt11);
        if (conflict) throw new LightningSendError(conflict);
        let id: string;
        try {
          id = await trackWalletWork(lib.acceptSend(client, plan.quote));
        } catch (error) {
          // The sats may have left before the failure. A new client reads the record and finds out
          // (it opens once this lock is free); until then the payment counts as on its way, so that
          // a retry cannot ask a Lightning address for a second invoice.
          const stored = (await lib.readWalletSwaps(pubkey, null)).find(
            (s) => s.direction === "send" && s.bolt11 === plan.bolt11 && s.status !== "unsent"
          );
          if (!stored || stored.status === "returned") throw error;
          void session.restart().catch(() => {});
          return stored.id;
        }
        const swap = (await lib.readWalletSwaps(pubkey, client)).find((s) => s.id === id);
        if (swap?.direction === "send" && swap.fundingTxid) {
          appendSendLog(browserStorage(), pubkey, {
            txid: swap.fundingTxid,
            destination: plan.address ?? plan.bolt11,
            kind: "lightning",
            amount: plan.giveSats,
            createdAt: Date.now(),
          });
        }
        return id;
      });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["wallet"] }),
  });
}

/** Creates a Lightning invoice that pays exactly `sats` into the wallet; the payer pays the fee. */
export function useCreateLightningInvoice() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["wallet", "lightning", "invoice"],
    mutationFn: async (sats: number) => {
      const { session, pubkey } = requireSession();
      const [lib, client] = await Promise.all([loadClient(), session.client()]);
      const swap = await withLock(writeLock(pubkey), () => lib.createInvoice(client, sats));
      const { bolt11 } = swap.artifact;
      const payerSats = Number(swap.give.amount);
      // What is shown must be what the invoice asks and what the wallet gets.
      if (Number(swap.take.amount) !== sats || invoiceSats(bolt11) !== payerSats) {
        throw new Error("The invoice does not match the quote. Create a new one.");
      }
      // The payment is claimed only while the key is unlocked, whether or not the dialog stays open.
      holdIdleLock(swap.expiresAt * 1000 + CLAIM_MARGIN_MS);
      return {
        id: swap.id as string,
        bolt11,
        sats,
        payerSats,
        feeSats: payerSats - sats,
        expiresAtMs: swap.expiresAt * 1000,
      };
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["wallet"] }),
  });
}

/** Asks the operator for the sats of a send whose lockup expired before it came back. */
export function useRecoverSwap() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["wallet", "lightning", "recover"],
    mutationFn: async (swap: WalletSwap) => {
      const { session } = requireSession();
      const client = await session.client();
      return trackWalletWork(client.recover(swap.id as Parameters<SwapClient["recover"]>[0]));
    },
    onSuccess: async ({ recovered }) => {
      if (recovered) toast.success("The sats are back in your wallet");
      else toast.error("Not back yet. Try again in a few minutes.");
      await queryClient.invalidateQueries({ queryKey: ["wallet"] });
    },
    onError: (error) => toast.error(error.message || "Could not recover the sats"),
  });
}
