"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { useMemo } from "react";
import { useForm } from "react-hook-form";
import { toast } from "react-toastify";
import * as z from "zod";
import { signingKey, useMerchantKey } from "@/hooks/accounts";
import { postSigned, requestSigned } from "@/lib/auth/signed-request";
import type {
  AdminDisputeDetail,
  AdminDisputeFilter,
  AdminDisputeRow,
} from "@/lib/backend/query-admin-disputes";
import type { AdminMerchantRow } from "@/lib/backend/query-admin-merchants";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { backend } from "@/lib/backend";
import { claimedFeeSettings, feeFormPrefill, type AdminSettings } from "@/lib/fee-address";
import { arkadeAddressSchema, feeBpsSchema } from "@/validators";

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

// The fee field is text in the form (a controlled number input fights partial typing) and becomes
// an integer number of basis points only when it is signed.
const feeFormSchema = z.object({
  feeBps: z
    .string()
    .trim()
    .regex(/^\d+$/, "Enter a whole number of basis points")
    .transform(Number)
    .pipe(feeBpsSchema),
  feeAddress: arkadeAddressSchema,
});
export type FeeFormInput = z.input<typeof feeFormSchema>;
export type FeeFormOutput = z.output<typeof feeFormSchema>;

export function useFeeForm(current: AdminSettings | null) {
  return useForm<FeeFormInput, unknown, FeeFormOutput>({
    defaultValues: { feeBps: "", feeAddress: "" },
    values: current
      ? { feeBps: String(current.feeBps), feeAddress: current.feeAddress }
      : undefined,
    resolver: zodResolver(feeFormSchema),
  });
}
