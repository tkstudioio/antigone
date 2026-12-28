"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { SingleKey, type VirtualCoin } from "@arkade-os/sdk";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { useSession } from "next-auth/react";
import { useMemo } from "react";
import { useForm } from "react-hook-form";
import { toast } from "@tkstudio/design-system";
import * as z from "zod";
import { signingKey, useMerchantKey } from "@/hooks/accounts";
import { useOperatorInfo } from "@/hooks/checkout";
import { getOperatorInfo, type OperatorInfo } from "@/lib/ark/operator";
import { postSigned, requestSigned } from "@/lib/auth/signed-request";
import type {
  AdminDisputeDetail,
  AdminDisputeFilter,
  AdminDisputeRow,
} from "@/lib/backend/query-admin-disputes";
import type { AdminMerchantRow } from "@/lib/backend/query-admin-merchants";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { backend } from "@/lib/backend";
import { syncPaymentNow } from "@/lib/sync-payment";
import { PaymentCoinError, pickPaymentCoin, readPaymentCoins } from "@/lib/contract/coins";
import {
  disputeEndOf,
  disputeHeld,
  liveOf,
  provesDispute,
  readContractHistory,
  strandedOf,
  type DisputeEnd,
} from "@/lib/contract/history";
import { sameId } from "@/lib/same-id";
import { CONTRACT_DUST } from "@/lib/contract/fee";
import {
  buildSpend,
  connectSpendClient,
  submitArbitrate,
  type UnsignedSpend,
} from "@/lib/contract/spend";
import {
  MISMATCH_LABELS,
  verifyDisputeForArbiter,
  type VerifiedDispute,
} from "@/lib/contract/verify";
import { computeVerdictSplit } from "@/lib/verdict";
import { claimedFeeSettings, feeFormPrefill, type AdminSettings } from "@/lib/fee-address";
import { MAX_FEE_BPS, arkadeAddressSchema } from "@/validators";

type AdminSettingsResponse = {
  settings: { feeBps: number } | null;
  feeAddressAction: SignedActionRecord | null;
};

const SETTINGS_KEY = ["admin", "settings"] as const;

export function useAdminSettingsQuery() {
  return useQuery({
    queryKey: SETTINGS_KEY,
    queryFn: async () => (await backend.get<AdminSettingsResponse>("/admin/settings")).data,
  });
}

/**
 * The fee state the admin page works with. The server's values are never trusted on their own: the
 * signed record is re-verified here against the key held in THIS browser (`useMerchantKey`), never
 * against the pubkey the session reports. The form starts from a VERIFIED signed body only.
 * `view` is null while the session is still loading.
 */
export function useAdminSettings() {
  const query = useAdminSettingsQuery();
  const key = useMerchantKey();
  const { data: session } = useSession();
  const sessionPubkey = session?.user.pubkey;
  const browserPubkey = key?.pubkey ?? null;
  const data = query.data;

  return useMemo(() => {
    if (!sessionPubkey) return { query, view: null };
    const stored = claimedFeeSettings(data?.settings ?? null, data?.feeAddressAction);
    const view = feeFormPrefill(stored, data?.feeAddressAction, { browserPubkey, sessionPubkey });
    return { query, view };
  }, [query, data, sessionPubkey, browserPubkey]);
}

export function useSaveAdminSettings() {
  const key = useMerchantKey();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["admin", "save-settings"],
    mutationFn: async (values: AdminSettings) =>
      requestSigned<AdminSettingsResponse>("PUT", "/admin/settings", values, signingKey(key)),
    onSuccess: (data) => {
      queryClient.setQueryData(SETTINGS_KEY, data);
      toast.success("Fee settings saved");
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not save"),
  });
}

const MERCHANTS_KEY = ["admin", "merchants"] as const;

export function useAdminMerchants(page: number) {
  return useQuery({
    queryKey: [...MERCHANTS_KEY, page],
    queryFn: async () =>
      (
        await backend.get<{ data: AdminMerchantRow[]; total: number; pageSize: number }>(
          "/admin/merchants",
          { params: { page } }
        )
      ).data,
  });
}

/** Every merchant (all pages, capped), for searching by name or key: the endpoint has no search. */
export function useAdminMerchantSearch(search: string) {
  const term = search.trim().toLowerCase();
  return useQuery({
    queryKey: [...MERCHANTS_KEY, "search"],
    enabled: term !== "",
    queryFn: async () => {
      const all: AdminMerchantRow[] = [];
      for (let page = 1; page <= MAX_SEARCH_PAGES; page++) {
        const { data } = await backend.get<{
          data: AdminMerchantRow[];
          total: number;
          pageSize: number;
        }>("/admin/merchants", { params: { page } });
        all.push(...data.data);
        if (page * data.pageSize >= data.total) break;
      }
      return all;
    },
    select: (all) =>
      all.filter((m) =>
        [m.displayName, m.pubkey, m.payoutAddress].some((v) => v.toLowerCase().includes(term))
      ),
  });
}
const MAX_SEARCH_PAGES = 25;

export function useAdminDisputes(page: number, filter: AdminDisputeFilter) {
  return useQuery({
    queryKey: ["admin", "disputes", filter, page],
    queryFn: async () =>
      (
        await backend.get<{ data: AdminDisputeRow[]; total: number; pageSize: number }>(
          "/admin/disputes",
          { params: { page, filter } }
        )
      ).data,
  });
}

/** Open disputes for the sidebar badge: page 1 of the default list, refreshed every minute. */
export function useOpenDisputeCount(): number | undefined {
  const disputes = useQuery({
    queryKey: ["admin", "disputes", "disputed", 1],
    queryFn: async () =>
      (
        await backend.get<{ data: AdminDisputeRow[]; total: number; pageSize: number }>(
          "/admin/disputes",
          { params: { page: 1, filter: "disputed" } }
        )
      ).data,
    refetchInterval: 60_000,
  });
  return disputes.data?.total;
}

export function useAdminDispute(id: string) {
  return useQuery({
    queryKey: ["admin", "dispute", id],
    queryFn: async () =>
      sameId(id, (await backend.get<AdminDisputeDetail>(`/admin/disputes/${id}`)).data),
    // The parties can end it while the page is open.
    refetchInterval: (query) => (query.state.data?.status === "disputed" ? 60_000 : false),
  });
}

export function useSuspendMerchant() {
  const key = useMerchantKey();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["admin", "suspend-merchant"],
    mutationFn: async ({ pubkey, suspended }: { pubkey: string; suspended: boolean }) =>
      postSigned<{ ok: true }>(
        `/admin/merchants/${pubkey}/suspend`,
        { suspended },
        signingKey(key)
      ),
    onSuccess: (_data, { suspended }) => {
      void queryClient.invalidateQueries({ queryKey: MERCHANTS_KEY });
      toast.success(suspended ? "Merchant suspended" : "Merchant restored");
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not update"),
  });
}

// The fee field is text in the form (a controlled number input fights partial typing): the admin
// types a percentage ("2.5"), which becomes an integer number of basis points only when it is
// signed (the API and the signed body keep basis points).
function percentToBps(percent: string): number {
  const [whole, fraction = ""] = percent.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}
const feeFormSchema = z
  .object({
    feePercent: z
      .string()
      .trim()
      .regex(/^\d+(\.\d{1,2})?$/, "Enter a percentage such as 1 or 2.5")
      .transform(percentToBps)
      .pipe(z.number().int().min(0).max(MAX_FEE_BPS, "The fee is at most 10%")),
    feeAddress: arkadeAddressSchema,
  })
  .transform(({ feePercent, feeAddress }) => ({ feeBps: feePercent, feeAddress }));
export type FeeFormInput = z.input<typeof feeFormSchema>;
export type FeeFormOutput = z.output<typeof feeFormSchema>;

/** Basis points as the percentage text the form shows: 250 -> "2.5", 100 -> "1". */
export function bpsToPercent(feeBps: number): string {
  return String(feeBps / 100);
}

export function useFeeForm(current: AdminSettings | null) {
  return useForm<FeeFormInput, unknown, FeeFormOutput>({
    defaultValues: { feePercent: "", feeAddress: "" },
    values: current
      ? { feePercent: bpsToPercent(current.feeBps), feeAddress: current.feeAddress }
      : undefined,
    resolver: zodResolver(feeFormSchema),
  });
}

// ---- Arbiter verdict ---------------------------------------------------------------------------

/** The verdict is on the operator but the gateway did not get its record: only the POST is retried. */
export class VerdictNotRecordedError extends Error {
  /** When the spend was surely with the operator (ms), as in the mutation's result. */
  readonly sentAt = Date.now();
  constructor(
    readonly txid: string,
    /** What the submitted verdict gave the buyer: the record must say the same. */
    readonly buyerAmount: number,
    detail: string,
    /** Refused for good (409: settled already, or past the deadline): sending it again cannot help. */
    readonly final: boolean
  ) {
    super(
      `The verdict is on the operator (transaction ${txid}) but could not be recorded: ${detail}`
    );
    this.name = "VerdictNotRecordedError";
  }
}

/** The dispute's contract, checked by this browser alone (`verifyDisputeForArbiter`). */
function verifyDispute(d: AdminDisputeDetail, arbiterPubkey: string, operator: OperatorInfo) {
  return verifyDisputeForArbiter({
    params: d.contractParams,
    address: d.contractAddress ?? "",
    contractVersion: d.contractVersion,
    paymentId: d.id,
    reference: d.reference,
    nonce: d.nonce,
    arbiterPubkey,
    operator,
    expected: { amount: d.amount, fee: d.fee },
  });
}

/**
 * What the arbiter's browser could establish about a dispute. `verified`: the contract is well
 * formed, names this browser's key and binds this payment. `coin` is the disputed coin at the
 * DERIVED disputed script, read from the operator. `proven`: a funded coin is or was there
 * (`provesDispute`), so the parameters (keys and payees included) are those of a real payment; without
 * it they are only consistent with each other, and the gateway could have invented them all.
 */
export type DisputeCheck =
  | { status: "loading" }
  | { status: "no-contract" }
  | { status: "locked" }
  | { status: "identity-mismatch" }
  | { status: "error"; detail: string }
  | { status: "blocked"; mismatches: string[] }
  | {
      status: "verified";
      verified: VerifiedDispute;
      coin: VirtualCoin | null;
      /** The disputed coin put on-chain, where no verdict can move it, when there is no `coin`. */
      stranded: VirtualCoin | null;
      /** How the dispute ended, as the network shows it: null while it is open, or not known. */
      ended: DisputeEnd | null;
      proven: boolean;
      /**
       * Whether a funded coin is live in the disputed contract: also true with no `coin`, when there
       * are several and it cannot be told which one is the payment. Null until the network was read.
       */
      held: boolean | null;
      /** Why there is no coin, once read. */
      coinError: string | null;
      /** The last read failed: what is here, if anything, is from an earlier one. */
      readFailed: boolean;
      /** When the network was last read (ms). */
      readAt: number;
    };

/** Verify the dispute shown on the page, and find its coin, before anything in it is believed. */
export function useDisputeCheck(d: AdminDisputeDetail): DisputeCheck {
  const key = useMerchantKey();
  const { data: session } = useSession();
  const operator = useOperatorInfo();
  const contract = useQuery({
    queryKey: [
      "admin",
      "dispute-check",
      d.id,
      d.contractVersion,
      d.contractAddress,
      JSON.stringify(d.contractParams),
      d.reference,
      d.nonce,
      d.amount,
      d.fee,
      key?.pubkey,
      operator.data?.signerPubkey,
    ],
    enabled: Boolean(d.contractAddress && key && operator.data),
    queryFn: () => verifyDispute(d, key!.pubkey, operator.data!),
    staleTime: Infinity,
    retry: false,
  });
  const verified = contract.data?.ok ? contract.data : null;
  const coin = useQuery({
    queryKey: ["admin", "dispute-coin", verified?.derived.disputeScript, d.coinOutpoint],
    enabled: verified !== null,
    queryFn: async (): Promise<{
      coin: VirtualCoin | null;
      stranded: VirtualCoin | null;
      ended: DisputeEnd | null;
      proven: boolean;
      held: boolean;
      error: string | null;
    }> => {
      const history = await readContractHistory(await connectSpendClient(), verified!);
      const proven = provesDispute(history);
      const held = disputeHeld(history);
      try {
        const { params } = verified!;
        const coins = liveOf(history);
        const found = pickPaymentCoin({ coins, params, hint: d.coinOutpoint, at: "disputed" });
        return { coin: found.coin, stranded: null, ended: null, proven, held, error: null };
      } catch (error) {
        if (error instanceof PaymentCoinError) {
          const stranded = strandedOf(history.filter((c) => c.at === "disputed"));
          const ended = disputeEndOf(history, d.coinOutpoint);
          return { coin: null, stranded, ended, proven, held, error: error.message };
        }
        throw error;
      }
    },
    refetchInterval: 60_000,
  });

  if (!d.contractAddress || !d.contractParams) return { status: "no-contract" };
  if (!key) return { status: "locked" };
  if (session?.user.pubkey && session.user.pubkey !== key.pubkey) {
    return { status: "identity-mismatch" };
  }
  if (operator.isError) {
    return { status: "error", detail: "The Arkade operator could not be reached." };
  }
  if (contract.isError) return { status: "error", detail: "The check did not complete." };
  if (!contract.data) return { status: "loading" };
  if (!contract.data.ok) return { status: "blocked", mismatches: contract.data.mismatches };
  return {
    status: "verified",
    verified: contract.data,
    coin: coin.data?.coin ?? null,
    stranded: coin.data?.stranded ?? null,
    ended: coin.data?.ended ?? null,
    proven: coin.data?.proven ?? false,
    held: coin.data?.held ?? null,
    coinError: coin.data?.error ?? null,
    readFailed: coin.isError,
    readAt: coin.dataUpdatedAt,
  };
}

/**
 * Everything the arbiter's browser checks and builds before signing (spec: arbiter trusts nothing
 * the gateway says about funds). Throws a user-facing error on any mismatch; signs nothing.
 *  1. the unlocked key is the session's (and so the admin's);
 *  2. the stored parameters name this key as arbiter, the amount and fee shown, bind this payment
 *     (`paymentRef`) and re-derive to the gateway's address on the operator this browser reads itself;
 *  3. the coin is looked up at the DERIVED PaymentDisputed script on the operator's indexer (the
 *     gateway's outpoint only chooses among several), unspent, not swept or expired: that is what
 *     proves the parameters (payees included) are the real on-chain contract;
 *  4. the split and the `arbitrate` spend are built from those verified values.
 */
async function prepareVerdict(input: {
  dispute: AdminDisputeDetail;
  buyerAmount: number;
  key: { pubkey: string; privateKey: string };
  sessionPubkey: string | undefined;
}) {
  const { dispute: d, buyerAmount, key, sessionPubkey } = input;
  if (sessionPubkey !== key.pubkey) {
    throw new Error("Identity mismatch: the unlocked key is not the signed-in account's");
  }
  if (!d.contractAddress) throw new Error("This dispute has no contract yet");
  const verified = await verifyDispute(d, key.pubkey, await getOperatorInfo());
  if (!verified.ok) {
    throw new Error(
      `Not verified: ${verified.mismatches.map((m) => MISMATCH_LABELS[m] ?? m).join("; ")}`
    );
  }
  const client = await connectSpendClient({ identity: SingleKey.fromHex(key.privateKey) });
  const { coin, at } = pickPaymentCoin({
    coins: await readPaymentCoins(client, verified.derived),
    params: verified.params,
    hint: d.coinOutpoint,
    at: "disputed",
  });
  const split = computeVerdictSplit({
    value: coin.value,
    fee: verified.params.fee,
    dust: CONTRACT_DUST,
    buyerAmount,
    amount: verified.params.amount,
  });
  const spend = buildSpend("arbitrate", {
    params: verified.params,
    vtxo: coin,
    at,
    split: { merchantShare: split.merchant },
  });
  return { client, spend, params: verified.params, version: verified.version };
}

export type VerdictPreview = {
  spend: UnsignedSpend;
  /** Each payout with who it goes to, from the verified parameters. */
  payouts: { to: "merchant" | "buyer" | "fee"; amount: number }[];
};

/**
 * The verified outputs the arbiter confirms before signing: runs `prepareVerdict` (reads the
 * operator, signs nothing) while `enabled`.
 */
export function useVerdictPreview(args: {
  dispute: AdminDisputeDetail;
  buyerAmount: number;
  enabled: boolean;
}) {
  const key = useMerchantKey();
  const { data: session } = useSession();
  return useQuery({
    queryKey: ["admin", "verdict-preview", args.dispute.id, args.buyerAmount],
    enabled: args.enabled && key !== null,
    retry: false,
    gcTime: 0,
    queryFn: async (): Promise<VerdictPreview> => {
      const { spend, params } = await prepareVerdict({
        dispute: args.dispute,
        buyerAmount: args.buyerAmount,
        key: key!,
        sessionPubkey: session?.user.pubkey,
      });
      const who = (script: string) =>
        script === params.merchantScript
          ? "merchant"
          : script === params.buyerRefundScript
            ? "buyer"
            : "fee";
      return {
        spend,
        payouts: spend.outputs.map((o) => ({ to: who(o.script), amount: o.amount })),
      };
    },
  });
}

/**
 * Sign and submit the verdict: re-runs `prepareVerdict` (a fresh coin), refuses when the outputs
 * differ from the previewed ones, sends the `arbitrate` spend to the operator with the arbiter
 * key, then posts the signed record (`POST /api/admin/disputes/<id>/verdict`) and asks `/sync`
 * to read the transaction now. With `txid` set (a retry after `VerdictNotRecordedError`) only
 * the record is posted.
 */
export function useSubmitVerdict(id: string) {
  const key = useMerchantKey();
  const { data: session } = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["admin", "dispute", id, "verdict"],
    mutationFn: async ({
      dispute,
      buyerAmount,
      previewed,
      txid: known,
    }: {
      dispute: AdminDisputeDetail;
      buyerAmount: number;
      previewed?: VerdictPreview["payouts"];
      txid?: string;
    }) => {
      if (!key) throw new Error("Unlock your key to sign the verdict");
      let txid = known;
      if (!txid) {
        const { client, spend, version } = await prepareVerdict({
          dispute,
          buyerAmount,
          key,
          sessionPubkey: session?.user.pubkey,
        });
        if (
          previewed &&
          JSON.stringify(previewed.map((p) => p.amount)) !==
            JSON.stringify(spend.outputs.map((o) => o.amount))
        ) {
          throw new Error("The coin changed since the preview: review the verdict again");
        }
        const outcome = await submitArbitrate(client, spend, version);
        if (outcome.kind === "duplicate") {
          throw new Error("The coin was spent in the meantime: reload the dispute");
        }
        txid = outcome.txid;
      }
      try {
        await postSigned(`/admin/disputes/${id}/verdict`, { buyerAmount, txid }, key.privateKey);
      } catch (error) {
        const detail = isAxiosError<{ error?: string }>(error)
          ? (error.response?.data?.error ?? error.message)
          : error instanceof Error
            ? error.message
            : "unknown error";
        const final = isAxiosError(error) && error.response?.status === 409;
        throw new VerdictNotRecordedError(txid, buyerAmount, detail, final);
      }
      await syncPaymentNow(id);
      return { sentAt: Date.now() };
    },
    onSuccess: () => toast.success("Verdict signed and sent"),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin", "dispute", id] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "dispute-coin"] });
      // A closed dispute's chat takes no more messages.
      void queryClient.invalidateQueries({ queryKey: ["chat", id] });
    },
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : "Could not sign the verdict"),
  });
}
