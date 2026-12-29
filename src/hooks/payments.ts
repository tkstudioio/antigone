"use client";

import { SingleKey } from "@arkade-os/sdk";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMemo } from "react";
import { useForm } from "react-hook-form";
import { toast } from "@tkstudio/design-system";
import { isAxiosError } from "axios";
import { z } from "zod";
import { signingKey, useMerchantKey } from "@/hooks/accounts";
import { useGatewayConfig, useOperatorInfo } from "@/hooks/checkout";
import { postSigned } from "@/lib/auth/signed-request";
import { backend } from "@/lib/backend";
import { syncPaymentNow } from "@/lib/sync-payment";
import type {
  MerchantPaymentDetail,
  MerchantPaymentRow,
  PaymentDto,
  StoredBuyerRelease,
} from "@/lib/backend/query-payments";
import {
  isReviewedValue,
  outpointOf,
  pickPaymentCoin,
  readPaymentCoins,
  type PaymentCoin,
} from "@/lib/contract/coins";
import {
  isOwnCoinStranded,
  liveOf,
  pickExtraCoin,
  readContractHistory,
  receivedState,
} from "@/lib/contract/history";
import { isLinkOf, requestedTerms } from "@/lib/link-pin";
import { sameId } from "@/lib/same-id";
import { CONTRACT_DUST } from "@/lib/contract/fee";
import {
  RenewFeeError,
  buildSpend,
  connectSpendClient,
  cosignRelease,
  presignPartialRefund,
  sameOutputs,
  submitRefund,
  submitUnsigned,
  type Payout,
} from "@/lib/contract/spend";
import { verifyMerchantPayment, type VerifiedPayment } from "@/lib/contract/verify";
import { extrasUnderReview, type ExtraFacts } from "@/lib/merchant/extra-payments";
import { withRateCheck, type MerchantVerification } from "@/lib/merchant/verification";
import type { RateCheck } from "@/lib/rate/check";
import {
  MAX_PRICE_VALUE,
  MIN_PRICE_VALUE,
  formatMoney,
  parseMoney,
  type Currency,
  type Price,
} from "@/lib/rate/money";
import {
  MAX_ITEM_NAME_LENGTH,
  MAX_ITEM_QUANTITY,
  MAX_PAYMENT_ITEMS,
  type ItemRefund,
  type PaymentItem,
} from "@/lib/payment-items";
import { computeVerdictSplit } from "@/lib/verdict";
import { typedRefundSats } from "@/lib/partial-refund";
import type { RatedAmount } from "@/lib/amount-unit";
import {
  MAX_PAYMENT_AMOUNT,
  type MerchantCreatePaymentInput,
  type MerchantPaymentsQuery,
} from "@/validators/payments";

export type { MerchantVerification };
export type { MerchantPaymentDetail, MerchantPaymentRow, PaymentDto };

type PaymentsResponse = { data: MerchantPaymentRow[]; total: number; pageSize: number };

const LIST_KEY = ["merchant", "payments"] as const;
const detailKey = (id: string) => ["merchant", "payment", id] as const;

/** Statuses that move on their own within minutes: a list showing one keeps refreshing. */
const IN_MOTION: readonly string[] = ["created", "awaiting_payment"];
const LIST_POLL_MS = 10_000;

export function useMerchantPayments(query: MerchantPaymentsQuery) {
  return useQuery({
    queryKey: [...LIST_KEY, query],
    // A link nobody has paid yet, or a customer mid-payment: the table follows it without a reload.
    refetchInterval: (q) =>
      q.state.data?.data.some((row) => IN_MOTION.includes(row.status)) ? LIST_POLL_MS : false,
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

/**
 * One payment of this merchant. Statuses move with the watcher (every 15 minutes, or a sync after
 * an action here), so the page refreshes every 30 s; `pollMs` is a faster pace for a surface that
 * is waiting for the customer right now (the New payment dialog).
 */
export function useMerchantPayment(id: string, options: { pollMs?: number } = {}) {
  return useQuery({
    queryKey: detailKey(id),
    queryFn: async () =>
      sameId(id, (await backend.get<MerchantPaymentDetail>(`/merchant/payments/${id}`)).data),
    refetchInterval: options.pollMs ?? 30_000,
  });
}

/**
 * A merchant-cancelled link: `expired` without a contract, while its checkout window had not
 * passed. (A link that merely timed out expires at `expiresAt`, so it is already in the past.)
 */
export function wasCancelled(payment: {
  status: string;
  contractAddress: string | null;
  expiresAt: string;
}): boolean {
  return (
    payment.status === "expired" &&
    payment.contractAddress === null &&
    Date.parse(payment.expiresAt) > Date.now()
  );
}

export function useMerchantVerification(
  payment: MerchantPaymentDetail | undefined
): MerchantVerification & { rateCheck: RateCheck | null } {
  const verification = useContractCheck(payment);
  // Verifies the quotes' signatures: once per answer, not per render.
  const { status } = verification;
  const verified = status === "verified" ? verification.verified : null;
  const rated = useMemo(
    () => (verified ? withRateCheck({ status: "verified", verified }, payment).rateCheck : null),
    [verified, payment]
  );
  return { ...verification, rateCheck: rated };
}

function useContractCheck(payment: MerchantPaymentDetail | undefined): MerchantVerification {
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

/**
 * The payment's own coin NOW, found at the VERIFIED contract's scripts on the operator's indexer.
 * `hint` (the gateway's outpoint) only chooses among several funded coins.
 */
const freshCoin = async (
  client: Awaited<ReturnType<typeof connectSpendClient>>,
  verified: VerifiedPayment,
  hint: string | null
) =>
  pickPaymentCoin({
    coins: await readPaymentCoins(client, verified.derived),
    params: verified.params,
    hint,
  });

/**
 * The payment's own coin as the network shows it, for the page: `coin` null when there is none (or
 * the gateway's hint leaves it undecided). `isSuccess` with no coin means the funds are not there.
 * `stranded`: the coin the gateway follows was put on-chain (`isStranded`), whatever else is there, or
 * nothing is left because the money was.
 * `values`: every live coin's value by outpoint (the extra ones too); `extras`: what became of
 * each coin and those under review, for `extraPayments`; `firstSeenMs`: when money first reached this contract.
 */
export function usePaymentCoin(verified: VerifiedPayment | null, hint: string | null) {
  return useQuery({
    queryKey: ["contract-coins", verified?.derived.script, hint],
    enabled: verified !== null,
    queryFn: async (): Promise<{
      coin: PaymentCoin | null;
      outpoint: string | null;
      stranded: boolean;
      values: Record<string, number>;
      extras: ExtraFacts;
      firstSeenMs: number | null;
    }> => {
      const history = await readContractHistory(await connectSpendClient(), verified!);
      const coins = liveOf(history);
      const funded = history.filter((c) => c.funded).map((c) => c.firstSeenMs);
      const facts = {
        values: Object.fromEntries(coins.map(({ coin }) => [outpointOf(coin), coin.value])),
        extras: {
          fates: Object.fromEntries(
            history.filter((c) => c.funded).map((c) => [outpointOf(c.coin), c.fate])
          ),
          underReview: extrasUnderReview(history, hint),
        },
        firstSeenMs: funded.length > 0 ? Math.min(...funded) : null,
        stranded: isOwnCoinStranded(history, hint),
      };
      try {
        const coin = pickPaymentCoin({ coins, params: verified!.params, hint });
        return { ...facts, coin, outpoint: outpointOf(coin.coin) };
      } catch {
        return { ...facts, coin: null, outpoint: null };
      }
    },
    refetchInterval: 60_000,
  });
}

/**
 * Whether the network confirms that the customer paid the whole amount since `sinceMs`
 * (`receivedState`), for a contract verified with this browser's key. Polled for as long as it is
 * `enabled` (the caller stops it once the sale is settled).
 */
export function useReceivedCheck(
  verified: VerifiedPayment | null,
  sinceMs: number,
  enabled: boolean
) {
  return useQuery({
    queryKey: ["contract-received", verified?.derived.script, sinceMs],
    enabled: enabled && verified !== null,
    queryFn: async () =>
      receivedState(
        await readContractHistory(await connectSpendClient(), verified!),
        verified!.params,
        sinceMs
      ),
    refetchInterval: 5_000,
  });
}

/** Ask the watcher to look at the payment now (best effort), then reload it. */
function useAfterSpend(id: string) {
  const queryClient = useQueryClient();
  return async () => {
    await syncPaymentNow(id);
    await queryClient.invalidateQueries({ queryKey: detailKey(id) });
    await queryClient.invalidateQueries({ queryKey: LIST_KEY });
    // The pay page (public view) renews through the same hook.
    await queryClient.invalidateQueries({ queryKey: ["checkout", id] });
    await queryClient.invalidateQueries({ queryKey: ["contract-coins"] });
    await queryClient.invalidateQueries({ queryKey: ["receipt-coin"] });
  };
}

/** The server's own message when the API answered with one, never axios' "status code 503". */
export const errorText = (err: unknown, fallback: string) => {
  if (isAxiosError<{ error?: string }>(err)) {
    if (err.response?.status === 503)
      return "Payments are not available right now. Try again later.";
    return err.response?.data?.error ?? fallback;
  }
  return err instanceof Error ? err.message : fallback;
};

/**
 * Refund one coin of the payment (the payment's coin or an extra coin) to the buyer: built in this
 * browser from the VERIFIED parameters and the coin as the indexer reports it, signed with the
 * merchant's key, sent straight to the operator. `extra` says the outpoint is one of the gateway's
 * extra coins: refused unless the network shows another one that is the payment (`pickExtraCoin`);
 * `reviewed` is the value the dialog showed, read from the network: a coin worth something else is
 * refused.
 */
export function useRefundCoin(id: string) {
  const key = useMerchantKey();
  const after = useAfterSpend(id);
  return useMutation({
    mutationKey: ["merchant", "payment", id, "refund"],
    mutationFn: async ({
      verified,
      outpoint,
      extra,
      reviewed,
    }: {
      verified: VerifiedPayment;
      outpoint: string;
      extra?: boolean;
      reviewed: number;
    }) => {
      if (!key) throw new Error("Unlock your account to refund");
      const client = await connectSpendClient({ identity: SingleKey.fromHex(key.privateKey) });
      const { coin, at } = extra
        ? pickExtraCoin(await readContractHistory(client, verified), outpoint)
        : await freshCoin(client, verified, outpoint);
      if (!isReviewedValue(verified.params, coin.value, reviewed)) {
        throw new Error("The funds changed since you reviewed this refund: reload the page");
      }
      const spend = buildSpend("refund", { params: verified.params, vtxo: coin, at });
      return submitRefund(client, spend, verified.version);
    },
    onSuccess: async () => {
      toast.success("Refund sent to the customer");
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
      if (!key) throw new Error("Unlock your account to be paid out");
      if (verified.version.buyerOnlyRelease) {
        throw new Error(
          "This payment needs no confirmation from you: the customer releases it alone"
        );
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
      toast.success("Paid out to your wallet");
      await after();
    },
    onError: (err) => toast.error(errorText(err, "Could not pay out")),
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

/**
 * The partial refund form: what the buyer gets back, typed in sats or, with `whole`, in the payment's
 * currency, and checked as sats against the contract's rules.
 */
export function usePartialRefundForm(terms: PartialRefundTerms, whole: RatedAmount | null) {
  const { value, fee, amount } = terms;
  const schema = useMemo(
    () =>
      z.object({
        buyerAmount: z
          .string()
          .trim()
          .superRefine((text, ctx) => {
            try {
              partialRefundSplit({ value, fee, amount }, typedRefundSats(text, whole));
            } catch (err) {
              ctx.addIssue({
                code: "custom",
                message: err instanceof Error ? err.message : "Invalid refund",
              });
            }
          }),
      }),
    [value, fee, amount, whole]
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
      items,
    }: {
      verified: VerifiedPayment;
      outpoint: string;
      /** Sats the buyer gets back; the merchant gets the rest after the gateway fee. */
      buyerAmount: number;
      /** The payouts the merchant reviewed: the signed build must be exactly these. */
      expected?: Payout[];
      /** Which items the refund is for (per line, sats or cents if priced): a note stored with the offer. */
      items?: ItemRefund[];
    }) => {
      if (!key) throw new Error("Unlock your account to offer a refund");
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
        { merchantShare: split.merchant, ...signed, ...(items?.length ? { items } : {}) },
        key.privateKey
      );
    },
    onSuccess: async () => {
      toast.success("Refund offered: the customer can accept it from their receipt");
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
          `Too early: the review period ends ${new Date(verified.params.claimAt * 1000).toLocaleString("en-US")}`
        );
      }
      const client = await connectSpendClient();
      const { coin, at } = await freshCoin(client, verified, outpoint);
      if (at !== "open") throw new Error("This payment is under review: it cannot be paid out yet");
      const spend = buildSpend("claim", { params: verified.params, vtxo: coin, at });
      return submitUnsigned(spend, { client, artifacts: verified.version });
    },
    onSuccess: async (outcome) => {
      toast.success(outcome.kind === "submitted" ? "Paid out to your wallet" : "Already paid out");
      await after();
    },
    onError: (err) => toast.error(errorText(err, "Could not pay out")),
  });
}

/**
 * After the reviewer's deadline, send a disputed coin back to the buyer (`fallback`: all but the
 * fee, to the refund script the contract fixes), with no key: the same spend the tick submits, so a
 * silent gateway cannot keep the refund from the buyer. The coin is re-read from the operator and
 * must be at the VERIFIED disputed script; the operator's clock enforces `arbitrateBy`.
 */
export function useFallbackCoin(id: string) {
  const after = useAfterSpend(id);
  return useMutation({
    mutationKey: ["payment", id, "fallback"],
    mutationFn: async ({ verified, outpoint }: { verified: VerifiedPayment; outpoint: string }) => {
      if (Date.now() < verified.params.arbitrateBy * 1000) {
        throw new Error("Too early: the reviewer can still decide");
      }
      const client = await connectSpendClient();
      const { coin, at } = await freshCoin(client, verified, outpoint);
      if (at !== "disputed") throw new Error("This payment is not under review");
      const spend = buildSpend("fallback", { params: verified.params, vtxo: coin, at });
      return submitUnsigned(spend, { client, artifacts: verified.version });
    },
    onSuccess: async (outcome) => {
      toast.success(
        outcome.kind === "submitted" ? "Your refund is on its way" : "Already sent back to you"
      );
      await after();
    },
    onError: (err) => toast.error(errorText(err, "Could not send the refund")),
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
      if (outcome.kind === "submitted") toast.success("Renewed");
      else toast.info("Nothing to renew: these funds have already moved");
      await after();
    },
    onError: (err) => toast.error(errorText(err, "Could not renew")),
  });
}

const wholeSats = (max: number, message: string) =>
  z
    .string()
    .trim()
    .regex(/^\d+$/, "Enter a whole number")
    .refine((t) => Number(t) > 0 && Number(t) <= max, message);

const UNREADABLE_MONEY = "Enter an amount like 12.50";

/** "from €1.00 to €100,000.00" */
const moneyRange = (currency: Currency, min: number) =>
  `from ${formatMoney({ currency, value: min })} to ${formatMoney({ currency, value: MAX_PRICE_VALUE })}`;

/** What is wrong with a typed sum of money, `min` cents at least, or null. */
function moneyProblem(text: string, currency: Currency, min: number): string | null {
  const cents = parseMoney(text);
  if (cents === null) return UNREADABLE_MONEY;
  return cents >= min && cents <= MAX_PRICE_VALUE
    ? null
    : `Enter an amount ${moneyRange(currency, min)}`;
}

/** A line's price in the merchant's currency; only the total has the higher floor of a payment. */
const linePrice = (currency: Currency) =>
  z
    .string()
    .trim()
    .superRefine((text, ctx) => {
      const message = moneyProblem(text, currency, 1);
      if (message) ctx.addIssue({ code: "custom", message });
    });

/** One line of the new payment form: text inputs, like the amount. */
const itemFormSchema = (currency: Currency | null) =>
  z.object({
    name: z.string().trim().min(1, "Name the item").max(MAX_ITEM_NAME_LENGTH),
    unitPrice: currency
      ? linePrice(currency)
      : wholeSats(MAX_PAYMENT_AMOUNT, "Enter a price in sats"),
    quantity: wholeSats(MAX_ITEM_QUANTITY, `1 to ${MAX_ITEM_QUANTITY}`),
  });

export type ItemFormValues = z.infer<ReturnType<typeof itemFormSchema>>;

/** A new, empty line of the form. */
export const emptyItem = (): ItemFormValues => ({ name: "", unitPrice: "", quantity: "1" });

/** A typed unit price in sats, or in cents of `currency`; 0 for what cannot be one yet. */
function unitPriceOf(text: string, currency: Currency | null): number {
  if (!currency) return /^\d+$/.test(text.trim()) ? Number(text) : 0;
  const cents = parseMoney(text) ?? 0;
  // A line past the cap is refused anyway, and would take the total out of the safe integers.
  return cents <= MAX_PRICE_VALUE ? cents : 0;
}

/**
 * The total of the form's lines that are filled in so far (the live total under the list): sats, or
 * cents of `currency`. In a currency a quantity above the cap counts as nothing: a pasted run of digits
 * would take the total out of the numbers money can be written in.
 */
export function formItemsTotal(
  items: readonly ItemFormValues[],
  currency: Currency | null
): number {
  return items.reduce((sum, item) => {
    const price = unitPriceOf(item.unitPrice, currency);
    const typed = /^\d+$/.test(item.quantity.trim()) ? Number(item.quantity) : 0;
    const quantity = currency && typed > MAX_ITEM_QUANTITY ? 0 : typed;
    return sum + price * quantity;
  }, 0);
}

/**
 * What the form asks for, sats or cents of `currency`: the one total, shown and sent. 0 for what cannot be
 * one yet.
 */
export function formTotal(v: CreatePaymentFormValues, currency: Currency | null): number {
  if (v.kind === "items") return formItemsTotal(v.items, currency);
  return currency ? (parseMoney(v.amount) ?? 0) : Number(v.amount);
}

/**
 * The new payment form: text inputs, turned into the signed body on submit. A fixed total has a typed
 * amount and a reason; a list of items adds up to the amount, and its title is optional. Amounts are
 * sats, or money in `currency`.
 */
export const createPaymentFormSchema = (currency: Currency | null) =>
  z
    .object({
      kind: z.enum(["total", "items"]),
      amount: z.string().trim(),
      items: z.array(itemFormSchema(currency)).max(MAX_PAYMENT_ITEMS),
      description: z.string().trim().max(500),
    })
    .superRefine((v, ctx) => {
      const amountIssue = (message: string) =>
        ctx.addIssue({ code: "custom", path: ["amount"], message });
      if (v.kind === "items") {
        if (v.items.length === 0) amountIssue("Add at least one item");
        const total = formItemsTotal(v.items, currency);
        if (!currency) {
          if (total > MAX_PAYMENT_AMOUNT) amountIssue("The total is too large");
        } else if (
          // Lines not filled in yet have their own messages.
          v.items.every((item) => moneyProblem(item.unitPrice, currency, 1) === null) &&
          v.items.length > 0 &&
          (total < MIN_PRICE_VALUE || total > MAX_PRICE_VALUE)
        ) {
          amountIssue(`The total must be ${moneyRange(currency, MIN_PRICE_VALUE)}`);
        }
        return;
      }
      if (!v.description) {
        ctx.addIssue({ code: "custom", path: ["description"], message: "Say what it is for" });
      }
      if (currency) {
        const message = moneyProblem(v.amount, currency, MIN_PRICE_VALUE);
        if (message) amountIssue(message);
      } else if (!/^\d+$/.test(v.amount)) {
        amountIssue("Enter a whole number of sats");
      } else if (!(Number(v.amount) > 0 && Number(v.amount) <= MAX_PAYMENT_AMOUNT)) {
        amountIssue("Enter an amount in sats");
      }
    });

export type CreatePaymentFormValues = z.infer<ReturnType<typeof createPaymentFormSchema>>;

export const EMPTY_PAYMENT_FORM: CreatePaymentFormValues = {
  kind: "total",
  amount: "",
  items: [],
  description: "",
};

/** The form's lines as the payment's items: unit prices in sats, or cents of `currency`. */
export const formItems = (
  items: readonly ItemFormValues[],
  currency: Currency | null
): PaymentItem[] =>
  items.map((item) => ({
    name: item.name.trim(),
    unitPrice: unitPriceOf(item.unitPrice, currency),
    quantity: Number(item.quantity),
  }));

export function useCreatePaymentForm(currency: Currency | null) {
  return useForm<CreatePaymentFormValues>({
    defaultValues: EMPTY_PAYMENT_FORM,
    resolver: zodResolver(createPaymentFormSchema(currency)),
  });
}

/** Where the pay page's links lead; null is none. */
export type ReturnUrls = { successUrl: string | null; cancelUrl: string | null };

/**
 * The signed body of `POST /api/merchant/payments` from the form's values. The link lifetime is left
 * out (the server uses the merchant's default). The return URLs are the merchant's defaults, sent
 * explicitly: the link's pin commits to them, so this browser must know them to check the link it gets.
 * With a `currency` the body asks a `price` in its cents instead of an `amount` in sats.
 */
export function createPaymentBody(
  v: CreatePaymentFormValues,
  urls: ReturnUrls,
  currency: Currency | null
) {
  // What the schema accepted; 0 would only be refused by the server.
  const typed = formTotal(v, currency);
  const ask: { price: Price; amount?: undefined } | { amount: number; price?: undefined } = currency
    ? { price: { currency, value: typed } }
    : { amount: typed };
  if (v.kind === "total") {
    return { ...ask, description: v.description, ...urls } satisfies MerchantCreatePaymentInput;
  }
  return {
    ...ask,
    items: formItems(v.items, currency),
    // Without a title the server uses the items' summary.
    ...(v.description ? { description: v.description } : {}),
    ...urls,
  } satisfies MerchantCreatePaymentInput;
}

export type CreatePaymentBody = ReturnType<typeof createPaymentBody>;

/**
 * Whether the link the gateway answered is the one of the order typed in this browser, for the key
 * unlocked here: checked before the merchant shows it to a customer.
 */
export const isRequestedLink = (
  payment: Pick<PaymentDto, "id" | "checkoutUrl">,
  merchantPubkey: string,
  body: CreatePaymentBody
): boolean =>
  isLinkOf(
    payment.checkoutUrl,
    window.location.origin,
    requestedTerms(payment.id, merchantPubkey, body)
  );

/** The gateway no longer has the payment (404), or refuses it because its record was changed (409). */
export const isGone = (error: unknown): boolean =>
  isAxiosError(error) && (error.response?.status === 404 || error.response?.status === 409);

/** Create a payment from the dashboard, signed with the key unlocked in this browser. */
export function useCreatePayment() {
  const key = useMerchantKey();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["merchant", "create-payment"],
    mutationFn: async (body: CreatePaymentBody) =>
      postSigned<PaymentDto>("/merchant/payments", body, signingKey(key)),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: LIST_KEY }),
    // No toast: the dialog shows the failure inline, next to the button (errorText).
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
    onError: (err) => toast.error(errorText(err, "Could not cancel")),
  });
}
