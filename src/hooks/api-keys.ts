"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { toast } from "react-toastify";
import type * as z from "zod";
import { postSigned } from "@/lib/auth/signed-request";
import { backend } from "@/lib/backend";
import useProfileStore from "@/stores/profile";
import { createApiKeySchema } from "@/validators";

export type ApiKeyRow = {
  id: number;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

/** Returned once by the create call: the only time the secret exists outside the merchant's hands. */
export type CreatedApiKey = Pick<ApiKeyRow, "id" | "name" | "prefix" | "createdAt"> & {
  secret: string;
};

const KEYS = ["merchant", "api-keys"] as const;

function useSigningKey(): string {
  const privateKey = useProfileStore((s) => s.account?.privateKey);
  if (!privateKey) return "";
  return privateKey;
}

function requireKey(privateKey: string): string {
  if (!privateKey) throw new Error("Unlock your account to sign this change");
  return privateKey;
}

export function useApiKeysQuery() {
  return useQuery({
    queryKey: KEYS,
    queryFn: async () => (await backend.get<{ keys: ApiKeyRow[] }>("/merchant/api-keys")).data.keys,
  });
}

export type CreateApiKeyValues = z.infer<typeof createApiKeySchema>;

export function useCreateApiKeyForm() {
  return useForm<CreateApiKeyValues>({
    defaultValues: { name: "" },
    resolver: zodResolver(createApiKeySchema),
  });
}

export function useCreateApiKey() {
  const privateKey = useSigningKey();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["merchant", "create-api-key"],
    mutationFn: async (values: CreateApiKeyValues) =>
      postSigned<CreatedApiKey>("/merchant/api-keys", values, requireKey(privateKey)),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: KEYS }),
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not create the key"),
  });
}

export function useRevokeApiKey() {
  const privateKey = useSigningKey();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ["merchant", "revoke-api-key"],
    mutationFn: async (id: number) =>
      postSigned<{ ok: true }>(`/merchant/api-keys/${id}/revoke`, {}, requireKey(privateKey)),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: KEYS });
      toast.success("API key revoked");
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not revoke the key"),
  });
}
