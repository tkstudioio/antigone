"use client";

import { SingleKey, type VirtualCoin } from "@arkade-os/sdk";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useForm } from "react-hook-form";
import { toast } from "@tkstudio/design-system";
import { z } from "zod";
import { checkArbiter, trustedArbiter, type ArbiterCheck } from "@/lib/arbiter-pin";
import { getOperatorInfo, type OperatorInfo } from "@/lib/ark/operator";
import { SignedRequestError, postSigned } from "@/lib/auth/signed-request";
import {
  PAYMENT_ACCESS_HEADER,
  checkLinkPin,
  linkOfHash,
  type LinkPinState,
  type PaymentLink,
} from "@/lib/link-pin";
import { registerFailure } from "@/lib/pay-page-stage";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { backend } from "@/lib/backend";
import { syncPaymentNow } from "@/lib/sync-payment";
import { sameId } from "@/lib/same-id";
import type { CheckoutView, LimitedCheckoutView } from "@/lib/backend/query-checkout";
import type { StoredRefundOffer } from "@/lib/backend/query-payments";
import {
  addCheckoutAttempt,
  saveContractBackup,
  checkoutStorageKey,
  defaultCheckoutStorage,
  findCheckoutKey,
  pendingAttempt,
  touchAttempt,
  retryAction,
  recordPrivateKey,
  isStorageWritable,
  parseCheckoutKeys,
  parseStoredLink,
  readCheckoutKeys,
  readPaymentLink,
  savePaymentLink,
  pickReceiptKey,
  type ReceiptKeySource,
  type CheckoutKeyRecord,
} from "@/lib/checkout-key";
import {
  codeHex,
  newReceiptCode,
  parseReceiptCode,
  receiptKeyFromCode,
  type ReceiptCode,
} from "@/lib/receipt-code";
import { pickPaymentCoin, readPaymentCoins, receiptCoins } from "@/lib/contract/coins";
import {
  disputeTxidOf,
  everFunded,
  liveOf,
  readContractHistory,
  strandedOf,
} from "@/lib/contract/history";
import { contractBackup, restoreContract, type ContractBackup } from "@/lib/contract-backup";
import { walletAddressForKey } from "@/lib/refund-wallet";
import type { PaymentParams } from "@/lib/contract/params";
import {
  buildSpend,
  connectSpendClient,
  cosignPartialRefund,
  presignRelease,
  readContractCoin,
  submitDispute,
  submitRelease,
  sameOutputs,
  type Payout,
} from "@/lib/contract/spend";
import {
  verifyPaymentContract,
  type GatewayTiming,
  type VerifiedPayment,
  type VerifyPaymentResult,
} from "@/lib/contract/verify";

import { disputeSchema } from "@/validators/payments";

export type { CheckoutView, LimitedCheckoutView };

type PublicConfig = {
  arbiterPubkey: string | null;
  feeAddressAction: SignedActionRecord | null;
  network: string;
  timing: GatewayTiming;
};

export const viewKey = (id: string) => ["checkout", id] as const;

/** Keys typed as a receipt code in this page, by payment id: in memory only, gone with the page. */
const typedKeys = new Map<string, { privateKey: string; pubkey: string }>();

/** The links this browser has of a payment: the page's own first, then the one it kept. */
function linksOf(id: string): PaymentLink[] {
  return [linkOfHash(window.location.hash), readPaymentLink(id)].filter((l) => l !== null);
}

/** The request headers of whoever has the link. */
const accessHeaders = (token: string | undefined): Record<string, string> =>
  token ? { [PAYMENT_ACCESS_HEADER]: token } : {};

/** A signed read as the payment's buyer, with each key this browser has; null when none is the buyer's. */
async function readAsBuyer<T>(id: string, path: string): Promise<T | null> {
  const records = readCheckoutKeys(id).map((record) => recordPrivateKey(record, id));
  const keys = [typedKeys.get(id)?.privateKey ?? null, ...records];
  for (const key of new Set(keys)) {
    if (!key) continue;
    try {
      return await postSigned<T>(path, {}, key);
    } catch (error) {
      if (!(error instanceof SignedRequestError) || ![401, 409].includes(error.status)) throw error;
    }
  }
  return null;
}

/**
 * The checkout view: the full one with the token of the link (the page's or the one kept here), or signed
 * with the payment's buyer key (kept here, or typed as a receipt code). With neither, what the gateway gives
 * for the id alone.
 */
export async function fetchView(id: string): Promise<CheckoutView | LimitedCheckoutView> {
  type View = CheckoutView | LimitedCheckoutView;
  const get = async (token?: string) =>
    sameId(id, (await backend.get<View>(`/pay/${id}`, { headers: accessHeaders(token) })).data);
  const tokens = [...new Set(linksOf(id).map((link) => link.token))];
  let view = await get(tokens[0]);
  if (view.limited && tokens[1]) view = await get(tokens[1]);
  if (!view.limited || view.status === "created") return view;
  const own = await readAsBuyer<CheckoutView>(id, `/pay/${id}/read`);
  return own ? sameId(id, own) : view;
}

/**
 * Whether a view still waits for funds: `awaiting_payment`, or `expired` with a contract (the
 * contract accepts a late payment, `expired → paid`).
 */
function watchesFunds(view: CheckoutView | LimitedCheckoutView | undefined): boolean {
  if (!view || view.limited) return false;
  return (
    view.status === "awaiting_payment" || (view.status === "expired" && view.contract !== null)
  );
}

export function useCheckoutView(id: string) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: viewKey(id),
    queryFn: async () => {
      // While it waits for funds, ask the server to read the indexer now (rate-limited, errors
      // ignored) so the buyer sees "paid" without waiting for the tick.
      const cached = queryClient.getQueryData<CheckoutView | LimitedCheckoutView>(viewKey(id));
      if (watchesFunds(cached)) {
        await backend.post(`/pay/${id}/sync`).catch(() => null);
      }
      const view = await fetchView(id);
      // An order this page has shown does not go away because the gateway stops giving it.
      if (view.limited && cached && !cached.limited)
        throw new Error("The order is not given again");
      return view;
    },
    refetchInterval: (query) => (watchesFunds(query.state.data) ? 10_000 : false),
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

function subscribeHash(listener: () => void) {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

/**
 * What the links this browser has (the page's address, the one kept) say about the order the gateway shows.
 * A link whose pin matches is kept, with the token as the gateway gives it now.
 */
export function useLinkPin(id: string, view: CheckoutView | undefined): LinkPinState {
  const hash = useSyncExternalStore(
    subscribeHash,
    () => window.location.hash,
    () => ""
  );
  const raw = useSyncExternalStore(
    subscribe,
    () => readRaw(id),
    () => null
  );
  const own = useMemo(() => linkOfHash(hash), [hash]);
  const state = useMemo(
    () =>
      view
        ? checkLinkPin([own, parseStoredLink(raw)], {
            ...view,
            merchantPubkey: view.merchant.pubkey,
          })
        : "none",
    [own, raw, view]
  );
  const link = own ?? parseStoredLink(raw);
  const pin = state === "ok" ? link?.pin : undefined;
  const token = view?.accessToken;
  useEffect(() => {
    if (pin && token && savePaymentLink(id, { pin, token })) notify();
  }, [id, pin, token]);
  return state;
}

let writable: boolean | undefined;
const storageWritable = () => (writable ??= isStorageWritable());

/**
 * This browser's checkout attempts for the payment (`pay:<id>`), re-read after every write and
 * after a reload. `loaded` is false during server rendering, where there is no storage.
 */
export function useCheckoutKeys(id: string): {
  loaded: boolean;
  writable: boolean;
  records: CheckoutKeyRecord[];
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
        ? { loaded: false, writable: true, records: [] }
        : { loaded: true, writable: canWrite, records: parseCheckoutKeys(raw, id) },
    [raw, canWrite, id]
  );
}

/**
 * Keep, next to this browser's key, everything needed to rebuild the contract without the gateway
 * (`contractBackup`). Written only from a VERIFIED contract, once: afterwards it is the reference
 * any other contract the gateway shows is compared with (`isSwapped`).
 */
export function useSaveContractBackup(input: {
  view: CheckoutView | undefined;
  verified: VerifiedPayment | null;
  operator: OperatorInfo | undefined;
}) {
  const { view, verified, operator } = input;
  useEffect(() => {
    if (!view || !verified || !operator) return;
    const backup = contractBackup(view, verified, operator);
    if (saveContractBackup(view.id, verified.params.buyerPk, backup)) notify();
  }, [view, verified, operator]);
}

/**
 * The contract this browser kept, rebuilt from its own record alone (`restoreContract`): what the page
 * acts on when the gateway shows another one, fails the check, or answers nothing.
 */
export function useStoredContract(
  pinned: { pubkey: string; contract: ContractBackup } | null
): VerifiedPayment | null {
  const stored = useQuery({
    queryKey: ["stored-contract", pinned?.contract.address, pinned?.pubkey],
    enabled: pinned !== null,
    queryFn: () => restoreContract(pinned!.contract, pinned!.pubkey),
    staleTime: Infinity,
    retry: false,
  });
  return pinned ? (stored.data ?? null) : null;
}

/** What a view says about the contract; null for a limited one, which says nothing. */
const contractOf = (view: CheckoutView | LimitedCheckoutView | null) =>
  view && !view.limited ? view : null;

type RegisterResponse = { params: PaymentParams; address: string; nonce: string };

/** Payment ids whose registration is in flight in this tab (StrictMode re-mounts, re-renders). */
const registering = new Set<string>();

/**
 * Register the buyer. A pending attempt of this browser (it still holds its code) is reused: its
 * key signs and its stored refund address is sent, so a reload never mints a second key. Only
 * without one is a FRESH receipt code drawn, and the attempt (code, refund address, time) is
 * stored under `pay:<id>` BEFORE anything is sent and never rewritten. The contract is read back
 * from the view and verified against the attempt whose key it names.
 *
 * When the request fails but the server already holds a contract for one of THIS browser's keys
 * (an earlier attempt committed and its response was lost, the retry got 409), the registration
 * is ours: the mutation resolves and the page moves on to verification instead of dead-ending.
 */
function useRegisterBuyer(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["checkout", id, "register"],
    mutationFn: async ({ operator }: { operator: OperatorInfo }) => {
      const pending = pendingAttempt(readCheckoutKeys(id));
      const pendingKey = pending ? recordPrivateKey(pending, id) : null;
      let pubkey: string;
      let privateKey: string;
      let refundAddress: string;
      if (pending && pendingKey) {
        // The earlier request may have committed (lost response): then the view names our key.
        const view = await queryClient
          .fetchQuery({ queryKey: viewKey(id), queryFn: () => fetchView(id), staleTime: 0 })
          .catch(() => null);
        const action = retryAction(contractOf(view), readCheckoutKeys(id));
        if (action === "resolve") return;
        if (action === "refuse") {
          throw new Error("This browser already started this payment: it is not started again");
        }
        // Never accepted: the server sets claimAt at this retry, so the record's time moves with it.
        if (action === "touch") {
          touchAttempt(id, pending.pubkey, Math.floor(Date.now() / 1000));
          notify();
        }
        pubkey = pending.pubkey;
        privateKey = pendingKey;
        refundAddress = pending.refundAddress;
      } else {
        // A fresh receipt code; the key and the refund address (the key's own wallet) derive
        // from it, so the buyer enters nothing.
        const code = newReceiptCode();
        const key = receiptKeyFromCode(code, id);
        pubkey = key.pubkey;
        privateKey = key.privateKey;
        refundAddress = walletAddressForKey(key.pubkey, operator);
        const record = {
          pubkey,
          code: codeHex(code),
          kind: "code" as const,
          refundAddress,
          registeredAt: Math.floor(Date.now() / 1000),
        };
        if (!addCheckoutAttempt(id, record)) {
          throw new Error("This browser does not let the checkout save your key");
        }
        notify();
      }
      try {
        await postSigned<RegisterResponse>(
          `/pay/${id}/contract`,
          { pubkey, buyerRefundAddress: refundAddress },
          privateKey,
          accessHeaders(linksOf(id)[0]?.token)
        );
      } catch (error) {
        const view = await queryClient
          .fetchQuery({ queryKey: viewKey(id), queryFn: () => fetchView(id), staleTime: 0 })
          .catch(() => null);
        const buyer = contractOf(view)?.contract?.buyerPubkey;
        if (!findCheckoutKey(readCheckoutKeys(id), buyer)) throw error;
      }
    },
    onSettled: () => {
      registering.delete(id);
      queryClient.invalidateQueries({ queryKey: viewKey(id) });
    },
  });
}

/**
 * Registers the buyer when the customer clicks "Pay now" (`start()`), once the operator's info is
 * loaded: a link scanner that merely opens the page registers nothing. Single-flight per payment
 * id across re-renders and StrictMode re-mounts. `started` is true from the click on; `failed` is
 * "final" when the gateway refused the registration (409: another contract version, a changed
 * dust, payout settings it cannot verify), else "retry"; `retry()` resets it and fires again.
 */
export function useStartPayment(
  id: string,
  input: { operator: OperatorInfo | undefined }
): { start(): void; started: boolean; failed: false | "retry" | "final"; retry(): void } {
  const { mutate, reset, status, error } = useRegisterBuyer(id);
  const operatorRef = useRef(input.operator);
  useEffect(() => {
    operatorRef.current = input.operator;
  });

  const start = useCallback(() => {
    const op = operatorRef.current;
    if (!op || registering.has(id)) return;
    registering.add(id);
    mutate({ operator: op });
  }, [id, mutate]);

  const retry = useCallback(() => {
    reset();
    start();
  }, [reset, start]);

  const failed = status === "error" ? registerFailure(error) : false;
  return { start, started: status !== "idle", failed, retry };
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
  /**
   * The refund address is the buyer key's own wallet; defaults to "the record was born from a
   * receipt code" (`kind`, kept after the code is saved, so the query does not re-run then).
   */
  refundToBuyerKey?: boolean;
}) {
  const { view, gateway, operator, record } = params;
  const refundToBuyerKey = params.refundToBuyerKey ?? record?.kind === "code";
  const contract = view?.contract ?? null;
  return useQuery<VerifyPaymentResult>({
    queryKey: [
      "checkout",
      view?.id,
      "verify",
      view?.contractVersion,
      contract?.address,
      JSON.stringify(contract?.params ?? null),
      record?.pubkey,
      record?.refundAddress,
      refundToBuyerKey,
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
        contractVersion: view!.contractVersion,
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
          refundToBuyerKey,
          registeredAt: record!.registeredAt,
        },
      }),
    staleTime: Infinity,
    retry: false,
  });
}

// --- Receipt unlock ---------------------------------------------------------------------------

type ReceiptKey = { privateKey: string; pubkey: string };
export type { ReceiptKeySource };

/**
 * The buyer key behind the pay page, by precedence:
 * 1. a `pay:<id>` record of this browser that still holds a code or a private key: no prompt;
 *    with several, the one naming `buyerPubkey`, else the newest;
 * 2. a code typed by the buyer (`unlockWithCode`).
 * The key lives in React state only: never in storage, a URL or a log. `lock()` forgets the typed
 * key. `loaded` is false during server rendering.
 */
export function useReceiptUnlock(
  id: string,
  buyerPubkey?: string | null
): {
  loaded: boolean;
  key: ReceiptKey | null;
  source: ReceiptKeySource | null;
  /** The code the buyer typed (source `code` only), so this page can build the PDF receipt. */
  typedCode: ReceiptCode | null;
  /** The buyer typed a well-formed code, whether or not it is this payment's. */
  codeTried: boolean;
  unlockWithCode(input: string): "ok" | "format" | "typo";
  lock(): void;
} {
  const queryClient = useQueryClient();
  const local = useCheckoutKeys(id);
  const [typed, setTyped] = useState<(ReceiptKey & { code: ReceiptCode }) | null>(null);

  const unlockWithCode = useCallback(
    (input: string): "ok" | "format" | "typo" => {
      const parsed = parseReceiptCode(input);
      if (!parsed.ok) return parsed.error;
      const key = receiptKeyFromCode(parsed.code, id);
      setTyped({ ...key, code: parsed.code });
      // Without the link, it is this key that opens the order.
      typedKeys.set(id, key);
      void queryClient.invalidateQueries({ queryKey: viewKey(id), exact: true });
      return "ok";
    },
    [id, queryClient]
  );
  const lock = useCallback(() => {
    setTyped(null);
    typedKeys.delete(id);
    void queryClient.resetQueries({ queryKey: viewKey(id), exact: true });
  }, [id, queryClient]);
  // The code is forgotten with the page, wherever the buyer goes next.
  useEffect(() => () => void typedKeys.delete(id), [id]);

  const picked = useMemo(
    () => pickReceiptKey({ paymentId: id, records: local.records, buyerPubkey, typed }),
    [id, local.records, buyerPubkey, typed]
  );
  const key = picked?.key ?? null;
  const source = picked?.source ?? null;
  const typedCode = source === "code" ? (typed?.code ?? null) : null;
  const codeTried = typed !== null;
  return { loaded: local.loaded, key, source, typedCode, codeTried, unlockWithCode, lock };
}

/**
 * The payment's coins as the Arkade operator's indexer reports them (never the gateway's word), at
 * the VERIFIED scripts. At the open one (`receiptCoins`): `coin`, the one to act on, and `funded`,
 * every funded coin (more than one: the buyer paid more than once). `disputed` is the coin at the
 * disputed one, null when there is none. What the buyer can do depends on these, the verified dates
 * and this browser's clock, never on the status the gateway reports.
 */
export type ReceiptCoins = {
  coin: VirtualCoin | null;
  funded: VirtualCoin[];
  disputed: VirtualCoin | null;
  /** The transaction that put `disputed` on hold, null when it cannot be read. */
  disputeTxid: string | null;
  /** A funded coin was there at some time: the buyer is never asked to pay again. */
  everFunded: boolean;
  /**
   * The buyer's money put on-chain (`isStranded`): the operator refuses every spend of it, so no
   * action is offered on it. Null when there is none.
   */
  stranded: VirtualCoin | null;
};

/** `waiting`: the page is asking for the money right now, so look for it every few seconds. */
export function useReceiptCoin(
  verified: VerifiedPayment | null,
  coinOutpoint: string | null,
  { waiting = false }: { waiting?: boolean } = {}
) {
  return useQuery({
    queryKey: ["receipt-coin", verified?.derived.script, coinOutpoint],
    enabled: Boolean(verified),
    queryFn: async (): Promise<ReceiptCoins> => {
      const { params } = verified!;
      const history = await readContractHistory(await connectSpendClient(), verified!);
      const live = liveOf(history);
      const at = (where: "open" | "disputed") =>
        live.filter((c) => c.at === where).map((c) => c.coin);
      const disputed = receiptCoins(at("disputed"), params, coinOutpoint).coin;
      return {
        ...receiptCoins(at("open"), params, coinOutpoint),
        disputed,
        disputeTxid: disputed ? disputeTxidOf(history, disputed) : null,
        everFunded: everFunded(history),
        stranded: strandedOf(history),
      };
    },
    refetchInterval: (query) => (waiting && !query.state.data?.everFunded ? COIN_POLL_MS : 60_000),
  });
}

/**
 * The buyer's release, built in this browser from the VERIFIED contract and the coin as the
 * indexer reports it. On a contract version where `release` needs the buyer and the operator only
 * (`version.buyerOnlyRelease`) the buyer submits it straight to the operator with the receipt key
 * and asks `/sync` to read it: the merchant does nothing. On an older version (the leaf also
 * needs the merchant, legacy) the Arkade transaction and every checkpoint are signed once
 * (R-P2-32) and stored for the merchant to co-sign (`POST /api/pay/<id>/release`, signed by that key).
 */
export function useBuyerRelease(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["checkout", id, "release"],
    mutationFn: async ({
      verified,
      outpoint,
      privateKey,
    }: {
      verified: VerifiedPayment;
      outpoint: string;
      privateKey: string;
    }) => {
      if (verified.version.buyerOnlyRelease) {
        const client = await connectSpendClient({ identity: SingleKey.fromHex(privateKey) });
        const { coin, at } = await readContractCoin(client, verified.derived, outpoint);
        if (at !== "open")
          throw new Error("A problem was reported on this payment: it can no longer be confirmed");
        const spend = buildSpend("release", { params: verified.params, vtxo: coin });
        const outcome = await submitRelease(client, spend, verified.version);
        if (outcome.kind === "duplicate") {
          throw new Error("This payment changed in the meantime: reload the page");
        }
        await syncPaymentNow(id);
        return "released" as const;
      }
      const client = await connectSpendClient();
      const { coin, at } = await readContractCoin(client, verified.derived, outpoint);
      if (at !== "open")
        throw new Error("A problem was reported on this payment: it can no longer be confirmed");
      const spend = buildSpend("release", { params: verified.params, vtxo: coin });
      const signed = await presignRelease(
        client,
        spend,
        SingleKey.fromHex(privateKey),
        verified.version
      );
      await postSigned(`/pay/${id}/release`, signed, privateKey);
      return "signed" as const;
    },
    onSuccess: (result) =>
      toast.success(
        result === "released"
          ? "Order confirmed: the merchant is being paid"
          : "Order confirmed: the merchant can now collect the payment"
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: viewKey(id) }),
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : "Could not confirm the order"),
  });
}

/**
 * The merchant's partial refund offer (its share and signed PSBTs), fetched while the view says
 * there is one. Nothing in it is trusted: `useAcceptPartialRefund` rebuilds the spend from the
 * verified contract and requires the PSBTs to be exactly that build.
 */
export function useRefundOffer(id: string, enabled: boolean) {
  return useQuery({
    queryKey: ["checkout", id, "refund-offer"],
    enabled,
    queryFn: async (): Promise<StoredRefundOffer> => {
      const token = linksOf(id)[0]?.token;
      const path = `/pay/${id}/refund-offer`;
      if (token) {
        const headers = accessHeaders(token);
        return (await backend.get<StoredRefundOffer>(path, { headers })).data;
      }
      const offer = await readAsBuyer<StoredRefundOffer>(id, `${path}/read`);
      if (!offer) throw new Error("Open the payment with its full link or your receipt code");
      return offer;
    },
    retry: false,
  });
}

/**
 * The coin the offer acts on, found at the verified scripts on the operator's indexer (the
 * gateway's outpoint only chooses among several), with the contract it is at: the offer applies to
 * a paid coin (open contract) and to a disputed one.
 */
export function useOfferCoin(verified: VerifiedPayment | null, coinOutpoint: string | null) {
  return useQuery({
    queryKey: ["refund-offer-coin", verified?.derived.script, coinOutpoint],
    enabled: Boolean(verified),
    queryFn: async () => {
      const coins = await readPaymentCoins(await connectSpendClient(), verified!.derived);
      return pickPaymentCoin({ coins, params: verified!.params, hint: coinOutpoint });
    },
    retry: false,
    refetchInterval: 60_000,
  });
}

/**
 * The buyer's half of a partial refund (one round, R-P2-32): this browser re-reads the coin from
 * the operator, rebuilds the `partialRefund` from the VERIFIED parameters and the merchant's
 * share, refuses when its outputs differ from the ones the buyer reviewed (`expected`), requires
 * the merchant's PSBTs to be exactly that build and to carry the merchant's signatures, signs its
 * own build with the receipt key, submits and finalizes; then asks `/sync` to read it.
 */
export function useAcceptPartialRefund(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["checkout", id, "accept-refund"],
    mutationFn: async ({
      verified,
      outpoint,
      offer,
      privateKey,
      expected,
    }: {
      verified: VerifiedPayment;
      outpoint: string;
      offer: StoredRefundOffer;
      privateKey: string;
      expected: Payout[];
    }) => {
      const client = await connectSpendClient();
      const { coin, at } = await readContractCoin(client, verified.derived, outpoint);
      const spend = buildSpend("partialRefund", {
        params: verified.params,
        vtxo: coin,
        at,
        split: { merchantShare: offer.merchantShare },
      });
      if (!sameOutputs(spend.outputs, expected)) {
        throw new Error("The payment changed since you reviewed this refund: review it again");
      }
      await cosignPartialRefund(
        client,
        spend,
        { psbt: offer.psbt, checkpoints: offer.checkpoints },
        SingleKey.fromHex(privateKey),
        verified.params.merchantPk,
        { artifacts: verified.version }
      );
      await syncPaymentNow(id);
    },
    onSuccess: () => toast.success("Refund accepted: it is on its way to you"),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: viewKey(id) });
      queryClient.invalidateQueries({ queryKey: ["checkout", id, "refund-offer"] });
      queryClient.invalidateQueries({ queryKey: ["refund-offer-coin"] });
      queryClient.invalidateQueries({ queryKey: ["receipt-coin"] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not accept"),
  });
}

/**
 * The dispute is open on the operator but the gateway did not get the reason (network error, rate
 * limit, ...): the transaction `txid` is the proof, and only the reason needs to be sent again.
 */
export class DisputeReasonNotSentError extends Error {
  constructor(
    readonly txid: string,
    detail: string
  ) {
    super(`Your report is in, but the message could not be sent: ${detail}`);
    this.name = "DisputeReasonNotSentError";
  }
}

/**
 * The buyer's dispute (spec 7.5): this browser builds `dispute` from the VERIFIED contract, the
 * `disputeScript` it derived itself (never the server's) and the coin re-read from the operator,
 * signs it with the receipt key and submits it; then the reason is posted (`POST
 * /api/pay/<id>/dispute`, signed by that key). With `txid` set (a retry after
 * `DisputeReasonNotSentError`) only the reason is posted. The status moves when the watcher sees
 * the transaction: `/sync` is asked to read it now. `reasonStored`: the gateway already holds a
 * reason (a second coin is being reported), so its refusal of another one is not a failure.
 */
export function useOpenDispute(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["checkout", id, "dispute"],
    mutationFn: async ({
      verified,
      outpoint,
      privateKey,
      reason,
      txid: known,
      reasonStored = false,
    }: {
      verified: VerifiedPayment;
      outpoint: string;
      privateKey: string;
      reason: string;
      txid?: string;
      reasonStored?: boolean;
    }) => {
      let txid = known;
      if (!txid) {
        const client = await connectSpendClient({ identity: SingleKey.fromHex(privateKey) });
        const { coin, at } = await readContractCoin(client, verified.derived, outpoint);
        if (at !== "open") throw new Error("A problem was already reported on this payment");
        const spend = buildSpend("dispute", {
          params: verified.params,
          vtxo: coin,
          disputeScript: verified.derived.disputeScript,
        });
        const outcome = await submitDispute(client, spend, verified.version);
        if (outcome.kind === "duplicate") {
          throw new Error("This payment changed in the meantime: reload the page");
        }
        txid = outcome.txid;
      }
      try {
        await postSigned(`/pay/${id}/dispute`, { reason, txid }, privateKey);
      } catch (error) {
        const detail = isAxiosError<{ error?: string }>(error)
          ? (error.response?.data?.error ?? error.message)
          : error instanceof Error
            ? error.message
            : "unknown error";
        if (!(reasonStored && error instanceof SignedRequestError && error.status === 409)) {
          throw new DisputeReasonNotSentError(txid, detail);
        }
      }
      await syncPaymentNow(id);
    },
    onSuccess: () => toast.success("Problem reported: an independent reviewer will look into it"),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: viewKey(id) });
      queryClient.invalidateQueries({ queryKey: ["receipt-coin"] });
    },
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : "Could not report the problem"),
  });
}

const disputeFormSchema = disputeSchema.pick({ reason: true });
export type DisputeFormValues = z.infer<typeof disputeFormSchema>;

export function useDisputeForm() {
  return useForm<DisputeFormValues>({
    defaultValues: { reason: "" },
    resolver: zodResolver(disputeFormSchema),
  });
}

/** How often the pay page looks for the money while it asks for it. */
const COIN_POLL_MS = 5_000;

/** What the buyer just did in this page, from the mutations of this payment (inline confirmation). */
export type BuyerActionNotice = "confirmed" | "reported" | "refund-accepted";

export function useBuyerActionNotice(id: string): BuyerActionNotice | null {
  const done = useMutationState({
    filters: { status: "success" },
    select: (mutation) => (mutation.options.mutationKey ?? []) as readonly unknown[],
  });
  const kinds = done.filter((key) => key[0] === "checkout" && key[1] === id).map((key) => key[2]);
  if (kinds.includes("dispute")) return "reported";
  if (kinds.includes("release")) return "confirmed";
  if (kinds.includes("accept-refund")) return "refund-accepted";
  return null;
}
