"use client";

import { SingleKey, type VirtualCoin } from "@arkade-os/sdk";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { toast } from "react-toastify";
import { useMerchantKey } from "@/hooks/accounts";
import { useGatewayConfig, useOperatorInfo } from "@/hooks/checkout";
import { backend } from "@/lib/backend";
import type {
  MerchantPaymentDetail,
  MerchantPaymentRow,
  StoredBuyerRelease,
} from "@/lib/backend/query-payments";
import {
  RenewFeeError,
  buildSpend,
  connectSpendClient,
  cosignRelease,
  submitRefund,
  submitUnsigned,
  type ContractName,
  type SpendCoin,
} from "@/lib/contract/spend";
import { verifyMerchantPayment, type VerifiedPayment } from "@/lib/contract/verify";
import type { MerchantPaymentsQuery } from "@/validators/payments";

export type { MerchantPaymentDetail, MerchantPaymentRow };

type PaymentsResponse = { data: MerchantPaymentRow[]; total: number; pageSize: number };

const LIST_KEY = ["merchant", "payments"] as const;
const detailKey = (id: string) => ["merchant", "payment", id] as const;

export function useMerchantPayments(query: MerchantPaymentsQuery) {
  return useQuery({
    queryKey: [...LIST_KEY, query],
    queryFn: async () =>
      (
        await backend.get<PaymentsResponse>("/merchant/payments", {
          params: {
            page: query.page,
            ...(query.status === "all" ? {} : { status: query.status }),
            ...(query.search ? { search: query.search } : {}),
          },
        })
      ).data,
  });
}

export function useMerchantPayment(id: string) {
  return useQuery({
    queryKey: detailKey(id),
    queryFn: async () =>
      (await backend.get<MerchantPaymentDetail>(`/merchant/payments/${id}`)).data,
    // Statuses move with the watcher (every 5 minutes, or a sync after an action here).
    refetchInterval: 30_000,
  });
}

/**
 * Where the merchant's check of a payment stands. `verified` is the ONLY thing that may enable a
 * refund, a co-signed release or a renewal: the contract re-derived in this browser and checked
 * against the key held here (`useMerchantKey`), never against the session's pubkey.
 */
export type MerchantVerification =
  | { status: "loading" }
  | { status: "no-contract" }
  | { status: "locked" }
  | { status: "identity-mismatch" }
  | { status: "error"; detail: string }
  | { status: "blocked"; mismatches: string[] }
  | { status: "verified"; verified: VerifiedPayment };

export function useMerchantVerification(
  payment: MerchantPaymentDetail | undefined
): MerchantVerification {
  const key = useMerchantKey();
  const { data: session } = useSession();
  const gateway = useGatewayConfig();
  const operator = useOperatorInfo();
  const ready = Boolean(payment?.contractParams && payment.contractAddress && key);
  const query = useQuery({
    queryKey: [
      "merchant",
      "payment",
      payment?.id,
      "verify",
      payment?.contractAddress,
      JSON.stringify(payment?.contractParams ?? null),
      payment?.payoutActions.map((a) => a.id).join(","),
      payment?.feeAddressAction?.id,
      payment?.amount,
      payment?.claimAt,
      payment?.buyerPubkey,
      payment?.buyerRefundAddress,
      key?.pubkey,
      gateway.data?.trusted,
      operator.data?.signerPubkey,
      operator.data?.dust,
    ],
    enabled: ready && Boolean(gateway.data && operator.data),
    queryFn: () =>
      verifyMerchantPayment({
        params: payment!.contractParams,
        address: payment!.contractAddress!,
        paymentId: payment!.id,
        reference: payment!.reference,
        nonce: payment!.nonce,
        payoutActions: payment!.payoutActions,
        feeAddressAction: payment!.feeAddressAction,
        arbiterPin: gateway.data!.trusted,
        operator: operator.data!,
        gateway: gateway.data!.config.timing,
        expected: {
          amount: payment!.amount,
          merchantPk: key!.pubkey,
          buyerPk: payment!.buyerPubkey ?? "",
          buyerRefundAddress: payment!.buyerRefundAddress ?? "",
          claimAt: payment!.claimAt ? Math.floor(Date.parse(payment!.claimAt) / 1000) : -1,
        },
      }),
    staleTime: Infinity,
    retry: false,
  });

  if (!payment) return { status: "loading" };
  if (!payment.contractParams || !payment.contractAddress) return { status: "no-contract" };
  if (!key) return { status: "locked" };
  if (session?.user.pubkey && session.user.pubkey !== key.pubkey) {
    return { status: "identity-mismatch" };
  }
  if (operator.isError) {
    return { status: "error", detail: "The Arkade operator could not be reached." };
  }
  if (gateway.isError) {
    return { status: "error", detail: "The gateway configuration could not be loaded." };
  }
  if (query.isError) return { status: "error", detail: "Verification did not complete." };
  if (!query.data) return { status: "loading" };
  if (!query.data.ok) {
    return query.data.mismatches.length > 0
      ? { status: "blocked", mismatches: query.data.mismatches }
      : { status: "error", detail: "Verification did not complete." };
  }
  return { status: "verified", verified: query.data };
}

/** `txid:vout` → the indexer's outpoint, or null for anything else. */
function parseOutpoint(outpoint: string): { txid: string; vout: number } | null {
  const match = /^([0-9a-f]{64}):(\d{1,9})$/.exec(outpoint);
  return match ? { txid: match[1], vout: Number(match[2]) } : null;
}

/**
 * The coin at `outpoint` as the operator's indexer reports it NOW (never the gateway's word), and
 * which of the payment's two contracts it is at. Throws a user-facing error when it is spent,
 * unknown or not at the verified contract.
 */
async function freshCoin(
  client: Awaited<ReturnType<typeof connectSpendClient>>,
  verified: VerifiedPayment,
  outpoint: string
): Promise<{ coin: VirtualCoin; at: ContractName }> {
  const point = parseOutpoint(outpoint);
  if (!point) throw new Error("Malformed coin outpoint");
  if (!client.indexer) throw new Error("No Arkade indexer");
  const { vtxos } = await client.indexer.getVtxos({ outpoints: [point] });
  const coin = vtxos.find((v) => v.txid === point.txid && v.vout === point.vout);
  if (!coin) throw new Error("The Arkade operator does not know this coin");
  if (coin.isSpent) throw new Error("This coin is already spent");
  const script = (coin as SpendCoin).script?.toLowerCase();
  if (script === verified.derived.script) return { coin, at: "open" };
  if (script === verified.derived.disputeScript) return { coin, at: "disputed" };
  throw new Error("This coin is not at the payment's contract");
}

/** Ask the watcher to look at the payment now (best effort), then reload it. */
function useAfterSpend(id: string) {
  const queryClient = useQueryClient();
  return async () => {
    await backend.post(`/pay/${id}/sync`).catch(() => null);
    await queryClient.invalidateQueries({ queryKey: detailKey(id) });
    await queryClient.invalidateQueries({ queryKey: LIST_KEY });
  };
}

const errorText = (err: unknown, fallback: string) =>
  err instanceof Error ? err.message : fallback;

/**
 * Refund one coin of the payment (the payment's coin or an extra coin) to the buyer: built in this
 * browser from the VERIFIED parameters and the coin as the indexer reports it, signed with the
 * merchant's key, sent straight to the operator.
 */
export function useRefundCoin(id: string) {
  const key = useMerchantKey();
  const after = useAfterSpend(id);
  return useMutation({
    mutationKey: ["merchant", "payment", id, "refund"],
    mutationFn: async ({ verified, outpoint }: { verified: VerifiedPayment; outpoint: string }) => {
      if (!key) throw new Error("Unlock your key to refund");
      const client = await connectSpendClient({ identity: SingleKey.fromHex(key.privateKey) });
      const { coin, at } = await freshCoin(client, verified, outpoint);
      const spend = buildSpend("refund", { params: verified.params, vtxo: coin, at });
      return submitRefund(client, spend);
    },
    onSuccess: async () => {
      toast.success("Refund sent to the buyer");
      await after();
    },
    onError: (err) => toast.error(errorText(err, "Could not refund")),
  });
}

/**
 * Co-sign the buyer's release (one round, R-P2-32): this browser rebuilds the release from the
 * verified parameters and the payment's coin, refuses a buyer transaction that is not exactly that
 * build, signs its own build, adds the buyer's signatures, submits and finalizes.
 */
export function useCosignRelease(id: string) {
  const key = useMerchantKey();
  const after = useAfterSpend(id);
  return useMutation({
    mutationKey: ["merchant", "payment", id, "cosign-release"],
    mutationFn: async ({
      verified,
      outpoint,
      buyerRelease,
    }: {
      verified: VerifiedPayment;
      outpoint: string;
      buyerRelease: StoredBuyerRelease;
    }) => {
      if (!key) throw new Error("Unlock your key to release");
      const client = await connectSpendClient();
      const { coin, at } = await freshCoin(client, verified, outpoint);
      const spend = buildSpend("release", { params: verified.params, vtxo: coin, at });
      return cosignRelease(
        client,
        spend,
        buyerRelease,
        SingleKey.fromHex(key.privateKey),
        verified.params.buyerPk
      );
    },
    onSuccess: async () => {
      toast.success("Payment released to your payout address");
      await after();
    },
    onError: (err) => toast.error(errorText(err, "Could not release")),
  });
}

/**
 * Renew one coin now, with no key (anyone may): one intent for this coin alone, which waits for
 * the operator's next batch (up to about a minute). Refused before the contract's renewal window,
 * and when the operator charges a fee (the pinned SDK cannot pay one).
 */
export function useRenewCoin(id: string) {
  const after = useAfterSpend(id);
  return useMutation({
    mutationKey: ["merchant", "payment", id, "renew"],
    mutationFn: async ({ verified, outpoint }: { verified: VerifiedPayment; outpoint: string }) => {
      const client = await connectSpendClient();
      const { coin, at } = await freshCoin(client, verified, outpoint);
      const opens = coin.expiresAt
        ? coin.expiresAt.getTime() - verified.params.renewalWindow * 1000
        : null;
      if (opens !== null && opens > Date.now()) {
        throw new Error(`Too early: renewal opens ${new Date(opens).toLocaleString("en-US")}`);
      }
      const spend = buildSpend("renew", { params: verified.params, vtxo: coin, at });
      try {
        return await submitUnsigned(spend, { client });
      } catch (err) {
        if (err instanceof RenewFeeError) {
          throw new Error(
            `The operator charges ${err.sats} sats for this renewal, which this app cannot pay yet: nothing was spent`
          );
        }
        throw err;
      }
    },
    onSuccess: async (outcome) => {
      toast.success(
        outcome.kind === "submitted" ? "Coin renewed" : "The coin was already renewed or spent"
      );
      await after();
    },
    onError: (err) => toast.error(errorText(err, "Could not renew")),
  });
}
