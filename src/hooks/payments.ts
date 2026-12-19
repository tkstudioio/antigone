"use client";

import { SingleKey } from "@arkade-os/sdk";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMemo } from "react";
import { useForm } from "react-hook-form";
import { toast } from "@tkstudio/design-system";
import { z } from "zod";
import { signingKey, useMerchantKey } from "@/hooks/accounts";
import { useGatewayConfig, useOperatorInfo } from "@/hooks/checkout";
import { postSigned } from "@/lib/auth/signed-request";
import { backend } from "@/lib/backend";
import type {
  MerchantPaymentDetail,
  MerchantPaymentRow,
  PaymentDto,
  StoredBuyerRelease,
} from "@/lib/backend/query-payments";
import { CONTRACT_DUST } from "@/lib/contract/fee";
import {
  RenewFeeError,
  buildSpend,
  connectSpendClient,
  cosignRelease,
  presignPartialRefund,
  readContractCoin,
  sameOutputs,
  submitRefund,
  submitUnsigned,
  type Payout,
} from "@/lib/contract/spend";
import { verifyMerchantPayment, type VerifiedPayment } from "@/lib/contract/verify";
import { computeVerdictSplit } from "@/lib/verdict";
import {
  MAX_PAYMENT_AMOUNT,
  type MerchantCreatePaymentInput,
  type MerchantPaymentsQuery,
} from "@/validators/payments";

export type { MerchantPaymentDetail, MerchantPaymentRow, PaymentDto };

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
    // Statuses move with the watcher (every 15 minutes, or a sync after an action here).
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
      payment?.contractVersion,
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
        contractVersion: payment!.contractVersion,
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

/** The coin at `outpoint`, read from the operator's indexer, at the VERIFIED contract. */
const freshCoin = (
  client: Awaited<ReturnType<typeof connectSpendClient>>,
  verified: VerifiedPayment,
  outpoint: string
) => readContractCoin(client, verified.derived, outpoint);

/** Ask the watcher to look at the payment now (best effort), then reload it. */
function useAfterSpend(id: string) {
  const queryClient = useQueryClient();
  return async () => {
    await backend.post(`/pay/${id}/sync`).catch(() => null);
    await queryClient.invalidateQueries({ queryKey: detailKey(id) });
    await queryClient.invalidateQueries({ queryKey: LIST_KEY });
    // The pay page (public view) renews through the same hook.
    await queryClient.invalidateQueries({ queryKey: ["checkout", id] });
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
      return submitRefund(client, spend, verified.version);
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
      if (verified.version.buyerOnlyRelease) {
        throw new Error("This payment needs no co-signature: the buyer releases it alone");
      }
      const client = await connectSpendClient();
      const { coin, at } = await freshCoin(client, verified, outpoint);
      const spend = buildSpend("release", { params: verified.params, vtxo: coin, at });
      return cosignRelease(
        client,
        spend,
        buyerRelease,
        SingleKey.fromHex(key.privateKey),
        verified.params.buyerPk,
        { artifacts: verified.version }
      );
    },
    onSuccess: async () => {
      toast.success("Payment released to your payout address");
      await after();
    },
    onError: (err) => toast.error(errorText(err, "Could not release")),
  });
}

/** What a partial refund is checked against: the coin as last seen and the contract's terms. */
export type PartialRefundTerms = { value: number; fee: number; amount: number };

/** The split of `value` for a buyer refund of `buyerAmount`, or the reason the contract refuses it. */
export function partialRefundSplit(terms: PartialRefundTerms, buyerAmount: number) {
  if (buyerAmount <= 0) throw new RangeError("The refund must be above 0 sats");
  return computeVerdictSplit({
    value: terms.value,
    fee: terms.fee,
    dust: CONTRACT_DUST,
    buyerAmount,
    amount: terms.amount,
  });
}

/** The partial refund form: the sats the buyer gets back, checked against the contract's rules. */
export function usePartialRefundForm(terms: PartialRefundTerms) {
  const { value, fee, amount } = terms;
  const schema = useMemo(
    () =>
      z.object({
        buyerAmount: z
          .string()
          .trim()
          .regex(/^\d+$/, "Enter a whole number of sats")
          .superRefine((text, ctx) => {
            try {
              partialRefundSplit({ value, fee, amount }, Number(text));
            } catch (err) {
              ctx.addIssue({
                code: "custom",
                message: err instanceof Error ? err.message : "Invalid refund",
              });
            }
          }),
      }),
    [value, fee, amount]
  );
  return useForm<{ buyerAmount: string }>({
    defaultValues: { buyerAmount: "" },
    resolver: zodResolver(schema),
  });
}

/**
 * Offer the buyer a partial refund (one round, R-P2-32): this browser re-reads the coin from the
 * operator, builds the `partialRefund` from the VERIFIED parameters and the split you chose,
 * refuses when it differs from the outputs you reviewed (`expected`: the coin moved), signs its
 * half with the merchant key and stores it (`POST /api/merchant/payments/<id>/refund-offer`). The
 * buyer's receipt rebuilds the same transaction and co-signs; nothing moves until then.
 */
export function useOfferPartialRefund(id: string) {
  const key = useMerchantKey();
  const after = useAfterSpend(id);
  return useMutation({
    mutationKey: ["merchant", "payment", id, "refund-offer"],
    mutationFn: async ({
      verified,
      outpoint,
      buyerAmount,
      expected,
    }: {
      verified: VerifiedPayment;
      outpoint: string;
      /** Sats the buyer gets back; the merchant gets the rest after the gateway fee. */
      buyerAmount: number;
      /** The payouts the merchant reviewed: the signed build must be exactly these. */
      expected?: Payout[];
    }) => {
      if (!key) throw new Error("Unlock your key to offer a refund");
      const client = await connectSpendClient();
      const { coin, at } = await freshCoin(client, verified, outpoint);
      const { params } = verified;
      const split = computeVerdictSplit({
        value: coin.value,
        fee: params.fee,
        dust: CONTRACT_DUST,
        buyerAmount,
        amount: params.amount,
      });
      const spend = buildSpend("partialRefund", {
        params,
        vtxo: coin,
        at,
        split: { merchantShare: split.merchant },
      });
      if (expected && !sameOutputs(spend.outputs, expected)) {
        throw new Error("The coin changed since you reviewed this refund: review it again");
      }
      const signed = await presignPartialRefund(
        client,
        spend,
        SingleKey.fromHex(key.privateKey),
        verified.version
      );
      await postSigned(
        `/merchant/payments/${id}/refund-offer`,
        { merchantShare: split.merchant, ...signed },
        key.privateKey
      );
    },
    onSuccess: async () => {
      toast.success("Refund offered: the buyer can accept it from their receipt");
      await after();
    },
    onError: (err) => toast.error(errorText(err, "Could not offer the refund")),
  });
}

/**
 * Renew one coin now, with no key (anyone may): one intent for this coin alone, which waits for
 * the operator's next batch (up to about a minute). Refused before the contract's renewal window,
 * and when the operator charges a fee (the pinned SDK cannot pay one).
 */
/**
 * Claim one coin now, with no key, once the dispute window is over (`claim`, the same spend the
 * tick submits every 15 minutes): the merchant gets amount − fee, the gateway the fee, any surplus
 * above dust goes back to the buyer. Anyone may submit it (merchant dashboard or pay page), so
 * a payment never depends on the tick alone. The coin is re-read from the operator: it must be at
 * the verified open script; the contract and the operator's clock enforce `claimAt`.
 */
export function useClaimCoin(id: string) {
  const after = useAfterSpend(id);
  return useMutation({
    mutationKey: ["payment", id, "claim"],
    mutationFn: async ({ verified, outpoint }: { verified: VerifiedPayment; outpoint: string }) => {
      if (Date.now() < verified.params.claimAt * 1000) {
        throw new Error(
          `Too early: the dispute window ends ${new Date(verified.params.claimAt * 1000).toLocaleString("en-US")}`
        );
      }
      const client = await connectSpendClient();
      const { coin, at } = await freshCoin(client, verified, outpoint);
      if (at !== "open") throw new Error("This coin is disputed: it cannot be claimed");
      const spend = buildSpend("claim", { params: verified.params, vtxo: coin, at });
      return submitUnsigned(spend, { client, artifacts: verified.version });
    },
    onSuccess: async (outcome) => {
      toast.success(
        outcome.kind === "submitted"
          ? "Claimed: the payout is on its way to the merchant"
          : "The coin was already claimed or spent"
      );
      await after();
    },
    onError: (err) => toast.error(errorText(err, "Could not claim")),
  });
}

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
        return await submitUnsigned(spend, { client, artifacts: verified.version });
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

/** The new payment form: text inputs, turned into the signed body on submit. */
const createPaymentFormSchema = z.object({
  amount: z
    .string()
    .trim()
    .regex(/^\d+$/, "Enter a whole number of sats")
    .refine((t) => Number(t) > 0 && Number(t) <= MAX_PAYMENT_AMOUNT, "Enter an amount in sats"),
  description: z.string().trim().min(1, "Describe what is being paid").max(500),
  reference: z.string().trim().max(128),
  linkTtlMinutes: z.string(),
  successUrl: z.union([z.literal(""), z.url("Must be an absolute http(s) URL")]),
  cancelUrl: z.union([z.literal(""), z.url("Must be an absolute http(s) URL")]),
});

export type CreatePaymentFormValues = z.infer<typeof createPaymentFormSchema>;

export function useCreatePaymentForm(defaultLinkTtlMinutes: number) {
  return useForm<CreatePaymentFormValues>({
    defaultValues: {
      amount: "",
      description: "",
      reference: "",
      linkTtlMinutes: String(defaultLinkTtlMinutes),
      successUrl: "",
      cancelUrl: "",
    },
    resolver: zodResolver(createPaymentFormSchema),
  });
}

/** The signed body of `POST /api/merchant/payments` from the form's values (empty = omitted). */
export function createPaymentBody(v: CreatePaymentFormValues): MerchantCreatePaymentInput {
  return {
    amount: Number(v.amount),
    description: v.description,
    linkTtlMinutes: Number(v.linkTtlMinutes),
    ...(v.reference ? { reference: v.reference } : {}),
    ...(v.successUrl ? { successUrl: v.successUrl } : {}),
    ...(v.cancelUrl ? { cancelUrl: v.cancelUrl } : {}),
  };
}

/** Create a payment from the dashboard, signed with the key unlocked in this browser. */
export function useCreatePayment() {
  const key = useMerchantKey();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["merchant", "create-payment"],
    mutationFn: async (values: CreatePaymentFormValues) =>
      postSigned<PaymentDto>("/merchant/payments", createPaymentBody(values), signingKey(key)),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: LIST_KEY }),
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : "Could not create the payment"),
  });
}

/** Cancel a payment link nobody opened (`created → expired`). */
export function useCancelPayment(id: string) {
  const key = useMerchantKey();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["merchant", "cancel-payment", id],
    mutationFn: async () =>
      postSigned<{ ok: true }>(`/merchant/payments/${id}/cancel`, {}, signingKey(key)),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: LIST_KEY });
      void queryClient.invalidateQueries({ queryKey: detailKey(id) });
      toast.success("Payment link cancelled");
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not cancel"),
  });
}
