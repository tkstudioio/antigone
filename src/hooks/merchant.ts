"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { useMemo } from "react";
import { useForm } from "react-hook-form";
import { toast } from "react-toastify";
import * as z from "zod";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { postSigned, requestSigned } from "@/lib/auth/signed-request";
import { backend } from "@/lib/backend";
import {
  checkMerchantSettingsIntegrity,
  verifyMerchantSettings,
  type MerchantSettings,
} from "@/lib/merchant/settings";
import useProfileStore from "@/stores/profile";
import { merchantSettingsSchema } from "@/validators";

type StoredMerchant = MerchantSettings & {
  pubkey: string;
  hasWebhookSecret: boolean;
  suspendedAt: string | null;
};

type MerchantSettingsResponse =
  | { merchant: StoredMerchant; action: SignedActionRecord | null }
  | { merchant: null; action: null };

const SETTINGS_KEY = ["merchant", "settings"] as const;

function usePrivateKey(): string {
  const privateKey = useProfileStore((s) => s.account?.privateKey);
  return privateKey ?? "";
}

function requireKey(privateKey: string): string {
  if (!privateKey) throw new Error("Unlock your account to sign this change");
  return privateKey;
}

export function useMerchantSettingsQuery() {
  return useQuery({
    queryKey: SETTINGS_KEY,
    queryFn: async () => (await backend.get<MerchantSettingsResponse>("/merchant/settings")).data,
  });
}

/**
 * The settings state the dashboard works with. The server's columns are never trusted on their own:
 * the signed record is re-verified here and compared with them (`integrity`). Forms start from the
 * VERIFIED signed settings when available, so saving again re-signs what the merchant last approved.
 */
export function useMerchantSettings() {
  const query = useMerchantSettingsQuery();
  const { data: session } = useSession();
  const pubkey = session?.user.pubkey;
  const { merchant, action } = query.data ?? { merchant: null, action: null };

  return useMemo(() => {
    const verified = pubkey && action ? verifyMerchantSettings(action, pubkey) : null;
    const integrity =
      merchant && pubkey ? checkMerchantSettingsIntegrity(merchant, action, pubkey) : null;
    const current: MerchantSettings | null =
      verified?.ok === true
        ? verified.settings
        : merchant
          ? {
              displayName: merchant.displayName,
              payoutAddress: merchant.payoutAddress,
              webhookUrl: merchant.webhookUrl,
            }
          : null;
    return { query, merchant, current, integrity };
  }, [query, merchant, action, pubkey]);
}

export function useSaveMerchantSettings() {
  const privateKey = usePrivateKey();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["merchant", "save-settings"],
    mutationFn: async (values: MerchantSettings) =>
      requestSigned<MerchantSettingsResponse>(
        "PUT",
        "/merchant/settings",
        values,
        requireKey(privateKey)
      ),
    onSuccess: (data) => {
      queryClient.setQueryData(SETTINGS_KEY, data);
      toast.success("Settings saved");
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not save"),
  });
}

// Settings page: only the fields it edits; the webhook URL is carried over from the current state.
const profileFormSchema = merchantSettingsSchema.pick({ displayName: true, payoutAddress: true });
export type ProfileFormValues = z.infer<typeof profileFormSchema>;

export function useMerchantProfileForm(current: MerchantSettings | null) {
  return useForm<ProfileFormValues>({
    defaultValues: { displayName: "", payoutAddress: "" },
    values: current
      ? { displayName: current.displayName, payoutAddress: current.payoutAddress }
      : undefined,
    resolver: zodResolver(profileFormSchema),
  });
}

// Webhooks page: an empty field means "no webhook".
const webhookFormSchema = z.object({
  webhookUrl: z.string().trim().max(2048),
});
export type WebhookFormValues = z.infer<typeof webhookFormSchema>;

export function useWebhookForm(current: MerchantSettings | null) {
  return useForm<WebhookFormValues>({
    defaultValues: { webhookUrl: "" },
    values: current ? { webhookUrl: current.webhookUrl ?? "" } : undefined,
    resolver: zodResolver(
      webhookFormSchema.refine(
        (v) =>
          v.webhookUrl === "" ||
          merchantSettingsSchema.shape.webhookUrl.safeParse(v.webhookUrl).success,
        { path: ["webhookUrl"], message: "Use an https URL (http is only allowed for localhost)" }
      )
    ),
  });
}

/** Reveal the webhook secret (session-authenticated GET; the secret is never in the settings GET). */
export function useRevealWebhookSecret() {
  return useMutation({
    mutationKey: ["merchant", "reveal-webhook-secret"],
    mutationFn: async () =>
      (await backend.get<{ secret: string | null }>("/merchant/webhook-secret")).data.secret,
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not load the secret"),
  });
}

export function useRotateWebhookSecret() {
  const privateKey = usePrivateKey();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["merchant", "rotate-webhook-secret"],
    mutationFn: async () =>
      postSigned<{ ok: true }>("/merchant/webhook-secret", {}, requireKey(privateKey)),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
      toast.success("Webhook secret rotated");
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not rotate"),
  });
}
