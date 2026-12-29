"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { useMemo } from "react";
import { useForm } from "react-hook-form";
import { toast } from "@tkstudio/design-system";
import * as z from "zod";
import { signingKey, useMerchantKey } from "@/hooks/accounts";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { postSigned, requestSigned } from "@/lib/auth/signed-request";
import { arkadeAddressForPubkey, fetchOperatorInfo } from "@/lib/ark/address";
import { backend } from "@/lib/backend";
import { returnUrlFieldSchema } from "@/lib/payment-link";
import { CURRENCIES, type Currency } from "@/lib/rate/money";
import {
  settingsFormPrefill,
  webhookFormPrefill,
  type MerchantSettings,
  type MerchantWebhook,
} from "@/lib/merchant/settings";
import {
  merchantSettingsSchema,
  webhookUrlSchema,
  type MerchantCheckoutSettings,
} from "@/validators";

type StoredMerchant = MerchantSettings &
  MerchantWebhook & {
    pubkey: string;
    hasWebhookSecret: boolean;
    suspendedAt: string | null;
    defaultLinkTtlMinutes: number | null;
    defaultSuccessUrl: string | null;
    defaultCancelUrl: string | null;
    defaultCurrency: Currency | null;
  };

type MerchantSettingsResponse =
  | {
      merchant: StoredMerchant;
      settingsAction: SignedActionRecord | null;
      webhookAction: SignedActionRecord | null;
      gatewayDefaultLinkTtlMinutes: number;
    }
  | {
      merchant: null;
      settingsAction: null;
      webhookAction: null;
      gatewayDefaultLinkTtlMinutes: number;
    };

const SETTINGS_KEY = ["merchant", "settings"] as const;

export function useMerchantSettingsQuery() {
  return useQuery({
    queryKey: SETTINGS_KEY,
    queryFn: async () => (await backend.get<MerchantSettingsResponse>("/merchant/settings")).data,
  });
}

/**
 * The merchant state the dashboard works with. The server's columns are never trusted on their
 * own: each signed record (settings, webhook) is re-verified here against the key held in THIS
 * browser (`useMerchantKey`), never against the pubkey the session reports. Forms start from a
 * VERIFIED signed body only (`settings.prefill`, `webhook.prefill`); otherwise they start empty.
 * The views are null while the session is still loading.
 */
export function useMerchantSettings() {
  const query = useMerchantSettingsQuery();
  const key = useMerchantKey();
  const { data: session } = useSession();
  const sessionPubkey = session?.user.pubkey;
  const browserPubkey = key?.pubkey ?? null;
  const data = query.data;

  return useMemo(() => {
    const merchant = data?.merchant ?? null;
    if (!sessionPubkey) return { query, merchant, settings: null, webhook: null };

    const keys = { browserPubkey, sessionPubkey };
    const settings = settingsFormPrefill(
      merchant && { displayName: merchant.displayName, payoutAddress: merchant.payoutAddress },
      data?.settingsAction,
      keys
    );
    // Never configured (no URL, no action) is "none"; a URL without a verifiable action is not.
    const webhook = webhookFormPrefill(
      merchant && (merchant.webhookUrl != null || data?.webhookAction)
        ? { webhookUrl: merchant.webhookUrl }
        : null,
      data?.webhookAction,
      keys
    );
    return { query, merchant, settings, webhook };
  }, [query, data, sessionPubkey, browserPubkey]);
}

export function useSaveMerchantSettings() {
  const key = useMerchantKey();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["merchant", "save-settings"],
    mutationFn: async (values: MerchantSettings) =>
      requestSigned<MerchantSettingsResponse>("PUT", "/merchant/settings", values, signingKey(key)),
    onSuccess: (data) => {
      queryClient.setQueryData(SETTINGS_KEY, data);
      toast.success("Settings saved");
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not save"),
  });
}

export function useSaveMerchantWebhook() {
  const key = useMerchantKey();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["merchant", "save-webhook"],
    mutationFn: async (values: MerchantWebhook) =>
      requestSigned<MerchantSettingsResponse>("PUT", "/merchant/webhook", values, signingKey(key)),
    onSuccess: (data) => {
      queryClient.setQueryData(SETTINGS_KEY, data);
      toast.success("Webhook saved");
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not save"),
  });
}

/** Save the defaults of new payments (link lifetime, return URLs, currency), signed. */
export function useSaveCheckoutSettings() {
  const key = useMerchantKey();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["merchant", "save-checkout-settings"],
    mutationFn: async (values: MerchantCheckoutSettings) =>
      requestSigned<MerchantSettingsResponse>(
        "PUT",
        "/merchant/checkout-settings",
        values,
        signingKey(key)
      ),
    onSuccess: (data) => {
      queryClient.setQueryData(SETTINGS_KEY, data);
      toast.success("Payment defaults saved");
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not save"),
  });
}

/**
 * The whole settings page behind one button: the business settings and/or the defaults of
 * new payments are two signed endpoints, saved one after the other (settings first: the defaults
 * need the merchant row), with one toast. Each step updates the cache as soon as it succeeds, so a
 * failure on the second step does not hide the first. Pass `settings: null` to skip a step.
 */
export function useSaveSettingsPage() {
  const key = useMerchantKey();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["merchant", "save-settings-page"],
    mutationFn: async (values: {
      settings: MerchantSettings | null;
      checkout: MerchantCheckoutSettings | null;
    }) => {
      let last: MerchantSettingsResponse | null = null;
      if (values.settings) {
        last = await requestSigned<MerchantSettingsResponse>(
          "PUT",
          "/merchant/settings",
          values.settings,
          signingKey(key)
        );
        queryClient.setQueryData(SETTINGS_KEY, last);
      }
      if (values.checkout) {
        last = await requestSigned<MerchantSettingsResponse>(
          "PUT",
          "/merchant/checkout-settings",
          values.checkout,
          signingKey(key)
        );
        queryClient.setQueryData(SETTINGS_KEY, last);
      }
      return last;
    },
    onSuccess: () => toast.success("Settings saved"),
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not save"),
  });
}

/**
 * The Arkade address of the key unlocked in this browser: the default payout suggestion for a
 * merchant without settings. Derived locally from the key and the operator's info, never read from
 * the server. Null while no key is unlocked; the query fails quietly (the form stays empty).
 */
export function useOwnArkadeAddress() {
  const key = useMerchantKey();
  const pubkey = key?.pubkey ?? null;
  return useQuery({
    queryKey: ["merchant", "own-arkade-address", pubkey],
    queryFn: async () => arkadeAddressForPubkey(pubkey!, await fetchOperatorInfo()),
    enabled: pubkey !== null,
    staleTime: Infinity,
  });
}

export type ProfileFormValues = MerchantSettings;

export function useMerchantProfileForm(current: MerchantSettings | null) {
  return useForm<ProfileFormValues>({
    defaultValues: { displayName: "", payoutAddress: "" },
    values: current ?? undefined,
    resolver: zodResolver(merchantSettingsSchema),
  });
}

// The defaults of new payments on the settings page; empty URLs mean none.
const checkoutFormSchema = z.object({
  currency: z.enum(["sats", ...CURRENCIES]),
  linkTtl: z.string(),
  successUrl: z.string().trim().pipe(returnUrlFieldSchema),
  cancelUrl: z.string().trim().pipe(returnUrlFieldSchema),
});
export type CheckoutFormValues = z.infer<typeof checkoutFormSchema>;

export function useCheckoutSettingsForm(stored: CheckoutFormValues) {
  return useForm<CheckoutFormValues>({
    values: stored,
    resolver: zodResolver(checkoutFormSchema),
  });
}

// Webhooks page: an empty field means "no webhook".
const webhookFormSchema = z.object({
  webhookUrl: z.string().trim().max(2048),
});
export type WebhookFormValues = z.infer<typeof webhookFormSchema>;

export function useWebhookForm(current: MerchantWebhook | null) {
  return useForm<WebhookFormValues>({
    defaultValues: { webhookUrl: "" },
    values: current ? { webhookUrl: current.webhookUrl ?? "" } : undefined,
    resolver: zodResolver(
      webhookFormSchema.refine(
        (v) => v.webhookUrl === "" || webhookUrlSchema.safeParse(v.webhookUrl).success,
        { path: ["webhookUrl"], message: "Use an https URL (http is only allowed for localhost)" }
      )
    ),
  });
}

/** Reveal the webhook secret: signed with the merchant key, so a session alone cannot read it. */
export function useRevealWebhookSecret() {
  const key = useMerchantKey();

  return useMutation({
    mutationKey: ["merchant", "reveal-webhook-secret"],
    mutationFn: async () =>
      (
        await postSigned<{ secret: string | null }>(
          "/merchant/webhook-secret/reveal",
          {},
          signingKey(key)
        )
      ).secret,
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not load the secret"),
  });
}

export function useRotateWebhookSecret() {
  const key = useMerchantKey();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["merchant", "rotate-webhook-secret"],
    mutationFn: async () =>
      postSigned<{ ok: true }>("/merchant/webhook-secret", {}, signingKey(key)),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
      toast.success("Webhook secret rotated");
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not rotate"),
  });
}

/** One row of `GET /api/merchant/webhook-deliveries` (`WebhookDeliveryRow` on the server). */
export type WebhookDeliveryRow = {
  id: string;
  type: string;
  paymentId: string;
  status: "pending" | "delivered" | "failed" | "no_endpoint";
  attempts: number;
  createdAt: string;
  nextAttemptAt: string | null;
  lastAttemptAt: string | null;
  lastHttpStatus: number | null;
  lastError: string | null;
};

type WebhookDeliveriesResponse = { data: WebhookDeliveryRow[]; total: number; pageSize: number };

/** The merchant's webhook events with their delivery state, newest first (one page). */
export function useWebhookDeliveries({ page }: { page: number }) {
  return useQuery({
    queryKey: ["merchant", "webhook-deliveries", { page }],
    queryFn: async () =>
      (
        await backend.get<WebhookDeliveriesResponse>("/merchant/webhook-deliveries", {
          params: { page },
        })
      ).data,
  });
}
