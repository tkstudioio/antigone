"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { SingleKey } from "@arkade-os/sdk";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { useSession } from "next-auth/react";
import { useMemo } from "react";
import { useForm } from "react-hook-form";
import { toast } from "@tkstudio/design-system";
import * as z from "zod";
import { signingKey, useMerchantKey } from "@/hooks/accounts";
import { getOperatorInfo } from "@/lib/ark/operator";
import { postSigned, requestSigned } from "@/lib/auth/signed-request";
import type {
  AdminDisputeDetail,
  AdminDisputeFilter,
  AdminDisputeRow,
} from "@/lib/backend/query-admin-disputes";
import type { AdminMerchantRow } from "@/lib/backend/query-admin-merchants";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { backend } from "@/lib/backend";
import { CONTRACT_DUST } from "@/lib/contract/fee";
import {
  buildSpend,
  connectSpendClient,
  readContractCoin,
  submitArbitrate,
  type UnsignedSpend,
} from "@/lib/contract/spend";
import { MISMATCH_LABELS, verifyDisputeForArbiter } from "@/lib/contract/verify";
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
    queryFn: async () => (await backend.get<AdminDisputeDetail>(`/admin/disputes/${id}`)).data,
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
  constructor(
    readonly txid: string,
    detail: string
  ) {
    super(
      `The verdict is on the operator (transaction ${txid}) but could not be recorded: ${detail}`
    );
    this.name = "VerdictNotRecordedError";
  }
}

/**
 * Everything the arbiter's browser checks and builds before signing (spec: arbiter trusts nothing
 * the gateway says about funds). Throws a user-facing error on any mismatch; signs nothing.
 *  1. the unlocked key is the session's (and so the admin's);
 *  2. the stored parameters name this key as arbiter, the amount and fee shown, and re-derive to the
 *     gateway's address on the operator this browser reads itself;
 *  3. the coin, re-read from the operator's indexer by outpoint, is unspent, not swept or expired
 *     and sits at the DERIVED PaymentDisputed script: that is what proves the parameters (payees
 *     included) are the real on-chain contract;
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
  if (!d.contractAddress || !d.coinOutpoint)
    throw new Error("This dispute has no contract coin yet");
  const operator = await getOperatorInfo();
  const verified = await verifyDisputeForArbiter({
    params: d.contractParams,
    address: d.contractAddress,
    contractVersion: d.contractVersion,
    arbiterPubkey: key.pubkey,
    operator,
    expected: { amount: d.amount, fee: d.fee },
  });
  if (!verified.ok) {
    throw new Error(
      `Not verified: ${verified.mismatches.map((m) => MISMATCH_LABELS[m] ?? m).join("; ")}`
    );
  }
  const client = await connectSpendClient({ identity: SingleKey.fromHex(key.privateKey) });
  const { coin, at } = await readContractCoin(client, verified.derived, d.coinOutpoint);
  if (at !== "disputed") throw new Error("The coin is not in the disputed contract");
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
        throw new VerdictNotRecordedError(txid, detail);
      }
      await backend.post(`/pay/${id}/sync`).catch(() => null);
    },
    onSuccess: () => toast.success("Verdict signed and sent"),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["admin", "dispute", id] }),
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : "Could not sign the verdict"),
  });
}
