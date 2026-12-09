"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useSyncExternalStore } from "react";
import { useForm } from "react-hook-form";
import { toast } from "react-toastify";
import { z } from "zod";
import { checkArbiter, trustedArbiter, type ArbiterCheck } from "@/lib/arbiter-pin";
import { isOnOperator } from "@/lib/ark/address";
import { getOperatorInfo, type OperatorInfo } from "@/lib/ark/operator";
import { postSigned } from "@/lib/auth/signed-request";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { backend } from "@/lib/backend";
import type { CheckoutView } from "@/lib/backend/query-checkout";
import {
  checkoutStorageKey,
  defaultCheckoutStorage,
  forgetCheckoutPrivateKey,
  isStorageWritable,
  newBuyerKey,
  parseCheckoutKey,
  readCheckoutKey,
  writeCheckoutKey,
  type CheckoutKeyRecord,
} from "@/lib/checkout-key";
import type { PaymentParams } from "@/lib/contract/params";
import {
  verifyPaymentContract,
  type GatewayTiming,
  type VerifyPaymentResult,
} from "@/lib/contract/verify";
import { arkadeAddressSchema } from "@/validators";

export type { CheckoutView };

type PublicConfig = {
  arbiterPubkey: string | null;
  feeAddressAction: SignedActionRecord | null;
  network: string;
  timing: GatewayTiming;
};

const viewKey = (id: string) => ["checkout", id] as const;

/**
 * The public checkout view; polled while the payment waits for funds. `pastExpiry` is this
 * browser's clock at fetch time: a `created` checkout past `expiresAt` is shown as expired even
 * before the tick marks it (the server refuses the registration with 410 anyway).
 */
export function useCheckoutView(id: string) {
  return useQuery({
    queryKey: viewKey(id),
    queryFn: async () => {
      const view = (await backend.get<CheckoutView>(`/pay/${id}`)).data;
      return { ...view, pastExpiry: Date.parse(view.expiresAt) <= Date.now() };
    },
    refetchInterval: (query) => (query.state.data?.status === "awaiting_payment" ? 10_000 : false),
  });
}

/**
 * The gateway's public config, with the arbiter key checked against this browser's TOFU pin
 * BEFORE it is used for anything: pinned on first sight, `trusted` is null on a mismatch.
 */
export function useGatewayConfig() {
  return useQuery({
    queryKey: ["public-config"],
    queryFn: async (): Promise<{
      config: PublicConfig;
      arbiter: ArbiterCheck | null;
      trusted: string | null;
    }> => {
      const config = (await backend.get<PublicConfig>("/public/config")).data;
      const arbiter = config.arbiterPubkey ? checkArbiter(config.arbiterPubkey) : null;
      return { config, arbiter, trusted: trustedArbiter(arbiter) };
    },
    staleTime: Infinity,
  });
}

/** The operator's info, fetched by this browser from the operator itself (never via the gateway). */
export function useOperatorInfo() {
  return useQuery({
    queryKey: ["operator-info"],
    queryFn: () => getOperatorInfo(),
    staleTime: 5 * 60_000,
  });
}

// `localStorage` has no change event inside the same tab: writers below call `notify()`.
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}
const notify = () => listeners.forEach((listener) => listener());

function readRaw(id: string): string | null {
  try {
    return defaultCheckoutStorage()?.getItem(checkoutStorageKey(id)) ?? null;
  } catch {
    return null;
  }
}

let writable: boolean | undefined;
const storageWritable = () => (writable ??= isStorageWritable());

/**
 * This browser's checkout record for the payment (`pay:<id>`), re-read after every write and after
 * a reload. `loaded` is false during server rendering, where there is no storage.
 */
export function useCheckoutKey(id: string): {
  loaded: boolean;
  writable: boolean;
  record: CheckoutKeyRecord | null;
} {
  const raw = useSyncExternalStore(
    subscribe,
    () => readRaw(id),
    () => undefined
  );
  const canWrite = useSyncExternalStore(subscribe, storageWritable, () => true);
  return useMemo(
    () =>
      raw === undefined
        ? { loaded: false, writable: true, record: null }
        : { loaded: true, writable: canWrite, record: parseCheckoutKey(raw) },
    [raw, canWrite]
  );
}

/** The buyer confirmed the receipt link is saved: drop the private key from this browser. */
export function confirmReceiptSaved(id: string) {
  forgetCheckoutPrivateKey(id);
  notify();
}

type RegisterResponse = { params: PaymentParams; address: string; nonce: string };

/**
 * Generate the buyer key (or reuse the one of an earlier attempt, whose registration may have
 * reached the server), store it under `pay:<id>` BEFORE sending anything, then post the signed
 * registration. The contract is read back from the view and verified there.
 */
export function useRegisterBuyer(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["checkout", id, "register"],
    mutationFn: async ({ refundAddress }: { refundAddress: string }) => {
      const previous = readCheckoutKey(id);
      const key = previous?.privateKey
        ? { privateKey: previous.privateKey, pubkey: previous.pubkey }
        : newBuyerKey();
      const record = { ...key, refundAddress, registeredAt: Math.floor(Date.now() / 1000) };
      if (!writeCheckoutKey(id, record)) {
        throw new Error("This browser does not let the checkout save your key");
      }
      notify();
      return postSigned<RegisterResponse>(
        `/pay/${id}/contract`,
        { pubkey: key.pubkey, buyerRefundAddress: refundAddress },
        key.privateKey
      );
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: viewKey(id) }),
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : "Could not start the payment"),
  });
}

/**
 * Verify the registered contract in this browser (spec 7.3 step 4). Runs only when every
 * independent input is at hand: the view, the pinned arbiter, the operator's own info and this
 * browser's record. Its result is the only thing that may unlock the QR.
 */
export function useContractVerification(params: {
  view: CheckoutView | undefined;
  gateway: { config: PublicConfig; trusted: string | null } | undefined;
  operator: OperatorInfo | undefined;
  record: CheckoutKeyRecord | null;
}) {
  const { view, gateway, operator, record } = params;
  const contract = view?.contract ?? null;
  return useQuery<VerifyPaymentResult>({
    queryKey: [
      "checkout",
      view?.id,
      "verify",
      contract?.address,
      JSON.stringify(contract?.params ?? null),
      record?.pubkey,
      record?.refundAddress,
      record?.registeredAt,
      gateway?.trusted,
      operator?.signerPubkey,
      operator?.dust,
    ],
    enabled: Boolean(view && contract && gateway && operator && record),
    queryFn: () =>
      verifyPaymentContract({
        params: contract!.params,
        address: contract!.address,
        paymentId: view!.id,
        reference: view!.reference,
        nonce: view!.nonce,
        merchantSettingsAction: view!.merchant.payoutAction,
        feeAddressAction: view!.feeAddressAction,
        arbiterPin: gateway!.trusted,
        operator: operator!,
        gateway: gateway!.config.timing,
        expected: {
          amount: view!.amount,
          merchantPk: view!.merchant.pubkey,
          buyerPk: record!.pubkey,
          buyerRefundAddress: record!.refundAddress,
          registeredAt: record!.registeredAt,
        },
      }),
    staleTime: Infinity,
    retry: false,
  });
}

/** Refund address form: an Arkade address of this network AND of the operator this browser uses. */
export function useRefundAddressForm(operator: OperatorInfo | undefined, initial: string) {
  const schema = useMemo(
    () =>
      z.object({
        refundAddress: arkadeAddressSchema.refine(
          (value) => !operator || isOnOperator(value, operator.signerPubkey, operator.network),
          "This address belongs to another Arkade operator"
        ),
      }),
    [operator]
  );
  return useForm<{ refundAddress: string }>({
    defaultValues: { refundAddress: initial },
    resolver: zodResolver(schema),
  });
}
