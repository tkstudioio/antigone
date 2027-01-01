"use client";

import { use, useEffect, useMemo, useState } from "react";
import { isAxiosError } from "axios";
import { Lock } from "lucide-react";
import { match } from "ts-pattern";

import { AmountUnitSwitch } from "@/components/amount-unit-switch";
import { CheckoutPayStep } from "@/components/checkout-pay-step";
import { CheckoutRefundField } from "@/components/checkout-refund-field";
import {
  CheckoutAlreadyPaid,
  CheckoutAltered,
  CheckoutArriving,
  CheckoutBlocked,
  CheckoutExpired,
  CheckoutIncomplete,
  CheckoutLightningLate,
  CheckoutLoadError,
  CheckoutLocked,
  CheckoutRegisterFailed,
  CheckoutStorageError,
  CheckoutSwapped,
  CheckoutUnconfirmed,
  CheckoutUnderpaid,
  CheckoutWorking,
  ExchangeRateWarning,
  MismatchList,
} from "@/components/checkout-stage-notices";
import { CheckoutTicket } from "@/components/checkout-ticket";
import { DisputeChatThread } from "@/components/dispute-chat-thread";
import { ExpiryBar } from "@/components/expiry-bar";
import { LightningPanel, MaybePaidNotice, PaymentMethods } from "@/components/lightning-panel";
import { ReceiptCodeCard } from "@/components/receipt-code-card";
import { formatWhen, receiptHeroText } from "@/components/receipt-presentation";
import { ReceiptRefundOfferCard } from "@/components/receipt-refund-offer-card";
import { ReceiptRefundWalletCard, RefundWalletBody } from "@/components/receipt-refund-wallet-card";
import {
  ReceiptOrderSection,
  ReceiptReleaseCard,
  type ReceiptView,
} from "@/components/receipt-release-card";
import { ReceiptCheckedNote, ReceiptTicket } from "@/components/receipt-ticket";
import { Button, Skeleton } from "@tkstudio/design-system";
import { refundBreakdown } from "@/lib/payment-items";
import {
  useBuyerActionNotice,
  useStartPayment,
  useCheckoutKeys,
  useCheckoutView,
  useContractVerification,
  useGatewayConfig,
  useLinkPin,
  useOperatorInfo,
  useReceiptCoin,
  useReceiptUnlock,
  useSaveContractBackup,
  useStoredContract,
  type BuyerActionNotice,
  type CheckoutView,
} from "@/hooks/checkout";
import { useLightningPayment } from "@/hooks/lightning";
import { useCurrentRate } from "@/hooks/rates";
import { useRefundField } from "@/hooks/refund-destination";
import { useRefundWallet } from "@/hooks/refund-wallet";
import { amountText, useAmountUnit, type AmountUnit } from "@/lib/amount-unit";
import type { OperatorInfo } from "@/lib/ark/operator";
import { samePubkey } from "@/lib/auth/verify-signed-action";
import {
  findCheckoutKey,
  pendingAttempt,
  pinnedAttempt,
  recordPrivateKey,
  refundChoiceOf,
  type CheckoutKeyRecord,
} from "@/lib/checkout-key";
import { contractBackup } from "@/lib/contract-backup";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { LIGHTNING_ENABLED } from "@/lib/lightning/config";
import { checkBuyerRate } from "@/lib/rate/check";
import { roundEstimate } from "@/lib/rate/current";
import { satsForPrice } from "@/lib/rate/rate";
import { lightningOffered } from "@/lib/lightning/guards";
import {
  payPageStage,
  showsRateWarning,
  type PayPageStage,
  type VerificationState,
} from "@/lib/pay-page-stage";
import { linkTtlLabel } from "@/lib/payment-link";
import { shownStatus, type PaymentStatus, type SeenCoin } from "@/lib/payment-status";
import { codeHex } from "@/lib/receipt-code";
import { receiptContract, showsDisputeChat } from "@/lib/receipt-contract";
import { receiptCodeCardData } from "@/lib/receipt-pdf";
import { signedRefundAddress } from "@/lib/refund-destination";
import { refundsToBuyerKey, walletAddressForKey } from "@/lib/refund-wallet";
import { formatPrice } from "@/lib/utils";

function withPaymentId(url: string, id: string): string {
  try {
    const target = new URL(url);
    target.searchParams.set("payment_id", id);
    return target.toString();
  } catch {
    return url;
  }
}

/** Why the payment could not be loaded: 409 is a record the gateway itself refuses. */
function loadFailure(error: unknown): "not-found" | "altered" | "unreachable" {
  const status = isAxiosError(error) ? error.response?.status : undefined;
  return status === 404 ? "not-found" : status === 409 ? "altered" : "unreachable";
}

/** Stages that show the actions on the coin themselves; every other one gets them underneath. */
const SHOWS_ACTIONS: PayPageStage["kind"][] = [
  "manage",
  "underpaid",
  "unconfirmed",
  "arriving",
  "stranded",
];

const NOTICE_TEXT: Record<BuyerActionNotice, string> = {
  reported: "You reported a problem. An independent reviewer will look into it.",
  "refund-accepted": "You accepted the refund. It is on its way to you.",
};

/**
 * The buyer's single page, from checkout to receipt (`/pay/<id>`): pay, paid, receipt. The buyer
 * is registered automatically; the key comes from this browser's `pay:<id>` record or a
 * receipt code, typed or in a receipt link (`useReceiptUnlock`), never from a server. Every gate fails closed: the QR is
 * rendered only from a `verifyPaymentContract` result that is `ok` for a contract registered with
 * the buyer's own key, and nothing is signed for an unverified contract.
 */
export function PaymentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const view = useCheckoutView(id);
  const gateway = useGatewayConfig();
  const operator = useOperatorInfo();
  // The order as the gateway gives it to whoever has the link or the receipt code; else `limited`.
  const v = view.data && !view.data.limited ? view.data : undefined;
  const limited = view.data?.limited ? view.data : null;
  const unlock = useReceiptUnlock(id, v?.contract?.buyerPubkey);
  const local = useCheckoutKeys(id);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const contract = v?.contract ?? null;
  const key = unlock.key;
  const ours = Boolean(key && contract && samePubkey(key.pubkey, contract.buyerPubkey));
  const stored = key ? findCheckoutKey(local.records, key.pubkey) : null;

  // With the receipt code alone, where refunds go is what the buyer signed when they registered.
  const registration = contract?.registration ?? null;
  const signedRefund = useMemo(
    () => (ours && key && !stored ? signedRefundAddress(registration, id, key.pubkey) : null),
    [ours, key, stored, registration, id]
  );

  const record = useMemo((): CheckoutKeyRecord | null => {
    if (!ours || !key || !contract || !gateway.data || !operator.data) return null;
    if (stored) return stored;
    const claimAt = contract.claimAt ? Math.floor(Date.parse(contract.claimAt) / 1000) : null;
    if (claimAt === null) return null;
    return {
      pubkey: key.pubkey,
      refundAddress: signedRefund ?? contract.buyerRefundAddress,
      ...(signedRefund &&
        signedRefund !== walletAddressForKey(key.pubkey, operator.data) && {
          refundTo: "external" as const,
        }),
      registeredAt: claimAt - gateway.data.config.timing.disputeWindowSec,
    };
  }, [ours, key, contract, gateway.data, operator.data, stored, signedRefund]);

  const verification = useContractVerification({
    view: v,
    gateway: gateway.data,
    operator: operator.data,
    record,
    // A code-derived key's refund address is its own wallet (`verifyPaymentContract` checks it), unless
    // the buyer entered one: this browser kept it, or their signature says so.
    refundToBuyerKey: (unlock.source === "code" || stored?.kind === "code") && !record?.refundTo,
  });
  // The contract this browser verified and kept is THE contract here, whatever the gateway shows now.
  const pinned = useMemo(() => pinnedAttempt(local.records), [local.records]);
  const rebuilt = useStoredContract(pinned);
  // The link says which order this must be: another one is never payable, Lightning included.
  const linkPin = useLinkPin(id, v);
  const shownVerified =
    ours && linkPin !== "mismatch" && verification.data?.ok ? verification.data : null;
  const {
    swapped,
    payable: verified,
    active,
  } = useMemo(
    () =>
      receiptContract({
        pinned,
        stored: rebuilt,
        shown: v ? v.contract : undefined,
        verified: shownVerified,
      }),
    [pinned, rebuilt, v, shownVerified]
  );
  const activeKey = pinned ? recordPrivateKey(pinned, id) : (key?.privateKey ?? null);

  useSaveContractBackup({ view: v, verified, operator: operator.data });
  // What the network shows at that contract: it overrules the gateway's status below.
  const coinQuery = useReceiptCoin(active, v?.coinOutpoint ?? null, {
    waiting: v?.status === "awaiting_payment",
  });
  const coins = coinQuery.data;
  const seen: SeenCoin | null = coins?.disputed
    ? { at: "disputed", value: coins.disputed.value, sinceMs: coins.disputed.createdAt.getTime() }
    : coins?.coin
      ? { at: "open", value: coins.coin.value, sinceMs: coins.coin.createdAt.getTime() }
      : null;

  // The money was put on-chain and none of it is left where the buyer can act on it.
  const stranded = Boolean(coins?.stranded) && seen === null;

  const verificationState: VerificationState =
    verification.fetchStatus === "idle" && verification.isPending
      ? { kind: "idle" }
      : verification.isPending
        ? { kind: "pending" }
        : verification.isError || !verification.data
          ? { kind: "error" }
          : verification.data.ok
            ? { kind: "ok" }
            : verification.data.mismatches.length > 0
              ? { kind: "mismatch", mismatches: verification.data.mismatches }
              : { kind: "error" };

  const timing = gateway.data?.config.timing;
  const chosenRefund = refundChoiceOf(pendingAttempt(local.records));
  const refundField = useRefundField(
    operator.data,
    chosenRefund.address ?? chosenRefund.lightning ?? ""
  );
  const startPayment = useStartPayment(id, {
    operator: operator.data,
    refund: refundField.destination ?? {},
  });

  // A priced payment's rate, checked apart from the contract: bad, no money is asked for and nothing is
  // sent on, and everything that acts on money already there stays.
  const rateCheck = useMemo(
    () =>
      v && verified
        ? checkBuyerRate({
            price: v.price,
            rate: v.rate,
            params: verified.params,
            ownRegisteredAtSec: stored?.registeredAt,
            disputeWindowSec: timing?.disputeWindowSec,
          })
        : null,
    [v, verified, stored, timing]
  );
  const badRate = rateCheck?.status === "bad";

  // Lightning lives at page level: the swap client must survive `pay` -> `lightning-late`. Its wallet
  // is off once the payment has a coin, before the receipt starts its own for the same key.
  const unpaid =
    Boolean(contract) &&
    (v?.status === "awaiting_payment" || v?.status === "expired") &&
    v.paidAmount === null &&
    seen === null &&
    !coins?.everFunded;
  const lnKey =
    LIGHTNING_ENABLED && key && verified && operator.data && unpaid ? key.privateKey : null;
  const lnWallet = useRefundWallet(lnKey, id);
  const lightning = useLightningPayment({
    paymentId: id,
    verified: lnKey ? verified : null,
    wallet: lnWallet.wallet,
    walletSats: lnWallet.balance.data?.available ?? null,
    dust: operator.data?.dust ?? 0,
    nowMs,
    held: badRate,
  });
  const stage: PayPageStage = payPageStage({
    // A refetch that fails keeps the last view: a gateway that goes silent does not take the page
    // (and its actions, which talk to the operator) away.
    viewError: view.isError && !view.data ? loadFailure(view.error) : null,
    // A code just typed is being tried: not a wrong one yet.
    limited:
      limited && !(unlock.codeTried && view.isFetching) ? { codeTried: unlock.codeTried } : null,
    depsError: (gateway.isError && !gateway.data) || (operator.isError && !operator.data),
    loaded: Boolean(v && gateway.data && operator.data && unlock.loaded && local.loaded),
    status: (view.data?.status ?? "created") as PaymentStatus,
    amount: verified?.params.amount ?? v?.amount ?? 0,
    paidAmount: v?.paidAmount ?? null,
    coin: seen,
    coinRead: coinQuery.isError ? "failed" : coinQuery.isPending ? "pending" : "ok",
    everFunded: coins?.everFunded ?? false,
    stranded,
    swapped,
    linkPin,
    expiresAtMs: v ? Date.parse(v.expiresAt) : Number.NaN,
    nowMs,
    hasContract: Boolean(contract),
    storageWritable: local.writable,
    arbiterTrusted: gateway.data ? Boolean(gateway.data.trusted) : true,
    registerStarted: startPayment.started,
    registerFailed: startPayment.failed,
    key: key && unlock.source ? { source: unlock.source, ours } : null,
    keyFromLink: unlock.fromLink,
    hasLocalRecord: stored !== null,
    verification: verificationState,
    // No result is not a good one.
    rateOk: rateCheck !== null && !badRate,
    registeredAtSec: stored
      ? stored.registeredAt
      : verified && timing
        ? verified.params.claimAt - timing.disputeWindowSec
        : null,
    payWindowSec: timing?.payWindowSec ?? 0,
    lightning: lightning.activity,
  });

  // A priced payment's figures come from the verified contract and its checked rate; without a good
  // rate the sats are shown, and before there are any, the price.
  const price = v?.price ?? null;
  const [chosenUnit, chooseUnit] = useAmountUnit();
  const rated = rateCheck?.status === "ok" ? rateCheck : null;
  const goodRate = rated?.rate ?? null;
  const ticketAmount = price ? (verified?.params.amount ?? null) : null;
  const ticketUnit: AmountUnit = badRate ? "sats" : "currency";
  const receiptUnit: AmountUnit = price && !goodRate ? "sats" : chosenUnit;
  // Only before "Pay": about what the price is worth now. It decides nothing.
  const todayRate = useCurrentRate(stage.kind === "start" ? (price?.currency ?? null) : null);
  let estimate: number | null = null;
  if (price && todayRate) {
    try {
      estimate = roundEstimate(satsForPrice(price, todayRate));
    } catch {
      // A price that is no sum of sats: no estimate.
    }
  }

  // The PDF needs the receipt code: the one this browser saved at checkout, or the one typed on
  // this device (kept in memory by the unlock), so a buyer on another device can download it too.
  const pdfRecord = useMemo((): CheckoutKeyRecord | null => {
    if (stored?.code) return stored;
    if (record && unlock.typedCode) {
      return { ...record, kind: "code", code: codeHex(unlock.typedCode) };
    }
    return null;
  }, [stored, record, unlock.typedCode]);

  // Building the card data re-verifies the payout signature: once per input, not per poll.
  const codeCard = useMemo(
    () =>
      v && verified && pdfRecord
        ? receiptCodeCardData(
            v,
            verified,
            pdfRecord,
            window.location.origin,
            pinned?.contract ?? (operator.data ? contractBackup(v, verified, operator.data) : null),
            rateCheck
          )
        : null,
    [v, verified, pdfRecord, operator.data, pinned, rateCheck]
  );

  const lnFunds = lightning.activity === "funds-waiting" && verified && (
    <RefundWalletBody
      paymentId={id}
      wallet={lnWallet}
      expected
      held={badRate}
      completePayment={
        badRate
          ? undefined
          : {
              amount: verified.params.amount,
              onComplete: lightning.complete,
              pending: lightning.completing,
            }
      }
    />
  );

  // Under review once the coin is there, even if the gateway has not said so (yet).
  const status = shownStatus((v?.status ?? "created") as PaymentStatus, seen);
  const notice = useBuyerActionNotice(id);
  const merchantName = active?.displayName || view.data?.merchant.displayName || "the merchant";
  // With money in the contract this browser kept, the buyer can act on it in every stage that does
  // not show the receipt: these spends need the operator and the key, not the gateway.
  const ownFunds = active && activeKey && operator.data && seen && (
    <ReceiptSections
      reportHere
      view={v ?? { id, status: "awaiting_payment", coinOutpoint: null, disputeOpened: false }}
      verified={active}
      privateKey={activeKey}
      operator={operator.data}
      merchant={merchantName}
      nowMs={nowMs}
    />
  );
  const showBack =
    stage.kind === "start" ||
    stage.kind === "registering" ||
    stage.kind === "pay" ||
    stage.kind === "expired" ||
    (stage.kind === "locked" && stage.unpaid);
  // `manage` prints its own receipt; `loading` and `error` have no order to print. An altered order is
  // not shown at all: its merchant and amount are not to be believed.
  const onTicket = !["manage", "loading", "error", "altered"].includes(stage.kind);
  // A saved code that cannot be read back blocks the pay step (below): no payment details.
  const codeUnreadable = Boolean(stored?.code) && !codeCard;

  const content = match(stage)
    .with({ kind: "loading" }, () => <Skeleton className="h-64 w-full" />)
    .with({ kind: "error" }, ({ reason }) => <CheckoutLoadError reason={reason} />)
    .with({ kind: "incomplete" }, () => <CheckoutIncomplete merchant={merchantName} />)
    .with({ kind: "altered" }, () => (
      <CheckoutAltered merchant={active?.displayName ?? "the merchant"} />
    ))
    .with({ kind: "swapped" }, () => <CheckoutSwapped merchant={merchantName} />)
    .with({ kind: "already-paid" }, () => <CheckoutAlreadyPaid merchant={merchantName} />)
    .with({ kind: "storage" }, () => <CheckoutStorageError />)
    .with({ kind: "arbiter" }, () => (
      <CheckoutBlocked
        merchant={merchantName}
        details={
          gateway.data?.arbiter?.status === "mismatch" ? (
            <div className="space-y-2">
              <p>
                The independent reviewer&apos;s key changed. This browser trusts{" "}
                <span className="font-mono break-all">{gateway.data.arbiter.pinned}</span>, but
                Antigone Pay now reports{" "}
                <span className="font-mono break-all">{gateway.data.arbiter.seen}</span>.
              </p>
            </div>
          ) : (
            <p>No reviewer key this browser can trust was reported.</p>
          )
        }
      />
    ))
    .with({ kind: "start" }, () => (
      <div className="space-y-3">
        <Button
          type="button"
          size="lg"
          className="w-full"
          onClick={startPayment.start}
          disabled={!operator.data || refundField.destination === null}
        >
          {price
            ? `Pay ${amountText({ price, amount: null, unit: "currency" })}`
            : v?.amount == null
              ? "Pay"
              : `Pay ${formatPrice(v.amount)}`}
        </Button>
        {estimate !== null && (
          <p className="text-center text-sm text-muted-foreground">About {formatPrice(estimate)}</p>
        )}
        <p className="text-center text-sm text-muted-foreground">
          You will have {linkTtlLabel(Math.round((timing?.payWindowSec ?? 0) / 60))} to pay.
        </p>
        <CheckoutRefundField field={refundField} />
      </div>
    ))
    .with({ kind: "registering" }, () => <CheckoutWorking>Preparing your payment…</CheckoutWorking>)
    .with({ kind: "register-failed" }, ({ final }) => (
      <CheckoutRegisterFailed
        final={final}
        note={startPayment.note}
        merchant={merchantName}
        onRetry={startPayment.retry}
      />
    ))
    .with({ kind: "expired" }, () => <CheckoutExpired merchant={merchantName} />)
    .with({ kind: "lightning-late" }, () => (
      <div className="space-y-4">
        <CheckoutLightningLate payable={lightning.stage.kind === "invoice"} />
        <MaybePaidNotice until={lightning.maybePaidUntil.lightning} />
        <LightningPanel
          stage={lightning.stage}
          amount={verified?.params.amount ?? 0}
          nowMs={nowMs}
          late
          maybePaid={lightning.maybePaidUntil.lightning !== null}
          fundsWaiting={lightning.activity === "funds-waiting"}
          onCreate={lightning.createInvoice}
          onComplete={lightning.complete}
          completing={lightning.completing}
        />
      </div>
    ))
    .with({ kind: "locked" }, ({ unpaid }) => (
      <CheckoutLocked
        unpaid={unpaid}
        wrongKey={false}
        merchant={merchantName}
        onSubmit={unlock.unlockWithCode}
      />
    ))
    .with({ kind: "wrong-key" }, () => (
      <CheckoutLocked
        unpaid={false}
        wrongKey
        merchant={merchantName}
        onSubmit={unlock.unlockWithCode}
      />
    ))
    .with({ kind: "verifying" }, () => (
      <CheckoutWorking>Checking this payment is safe…</CheckoutWorking>
    ))
    .with({ kind: "blocked" }, ({ mismatches }) => (
      <CheckoutBlocked
        merchant={merchantName}
        lightningUnderWay={badRate && lightning.activity !== "none"}
        details={<MismatchList names={mismatches} />}
      />
    ))
    .with({ kind: "unverifiable" }, () => (
      <CheckoutBlocked
        merchant={merchantName}
        retry
        details={<p>The check in this browser did not complete.</p>}
      />
    ))
    .with({ kind: "pay" }, ({ remainingMs }) =>
      // Built only from the verified result (re-derived address, verified amount).
      v && verified && contract && timing ? (
        codeUnreadable ? (
          <CheckoutBlocked
            merchant={merchantName}
            details={
              <p>
                The receipt code saved in this browser could not be read, so the payment details are
                not shown. Use the receipt code you saved, or ask {merchantName} for a new payment
                link.
              </p>
            }
          />
        ) : (
          <div className="space-y-4">
            <ExpiryBar expiresAt={v.expiresAt} ttlSec={timing.payWindowSec} nowMs={nowMs} />
            <PaymentMethods
              lightning={lightning}
              // The wallet must be ready: a swap cannot be quoted before.
              offered={lightningOffered({
                enabled: lnKey !== null && lnWallet.ready,
                amount: verified.params.amount,
                remainingMs,
              })}
              amount={verified.params.amount}
              nowMs={nowMs}
              arkade={
                <CheckoutPayStep
                  verified={verified}
                  refundAddress={contract.buyerRefundAddress}
                  ownAddress={record?.refundTo === "external"}
                  priced={price !== null}
                />
              }
            />
            {codeCard && !lnFunds && (
              <p className="text-center text-xs text-muted-foreground">
                Your receipt code is saved in this browser. You can save your receipt right after
                you pay.
              </p>
            )}
          </div>
        )
      ) : (
        <Skeleton className="h-64 w-full" />
      )
    )
    .with({ kind: "pay-blocked" }, () => (
      <CheckoutBlocked
        merchant={merchantName}
        details={
          <div className="space-y-2">
            <MismatchList names={["claimAt"]} />
            <p>
              This browser did not start this payment, and its protection period began earlier than
              a payment opened just now would allow. Pay from the device where you started it, or
              ask {merchantName} for a new payment link.
            </p>
          </div>
        }
      />
    ))
    // What happened and what to do is the first card under the paper.
    .with({ kind: "stranded" }, () => null)
    .with({ kind: "arriving" }, () => <CheckoutArriving paid={seen?.value ?? 0} />)
    .with({ kind: "unconfirmed" }, () => (
      <CheckoutUnconfirmed paid={v?.paidAmount ?? seen?.value ?? 0} merchant={merchantName} />
    ))
    .with({ kind: "underpaid" }, () => (
      <CheckoutUnderpaid
        paid={v?.paidAmount ?? seen?.value ?? 0}
        amount={verified?.params.amount ?? v?.amount ?? null}
        merchant={merchantName}
      />
    ))
    .with({ kind: "manage" }, () =>
      v && verified && contract && key && operator.data ? (
        <div className="space-y-4">
          {badRate && <ExchangeRateWarning />}
          {v.refundOffer && !stranded && (v.status === "paid" || v.status === "disputed") && (
            <ReceiptRefundOfferCard
              view={v}
              verified={verified}
              privateKey={key.privateKey}
              merchant={merchantName}
              rated={rated}
            />
          )}
          <ReceiptTicket
            hero={receiptHeroText({
              status,
              amount: verified.params.amount,
              price,
              unit: receiptUnit,
              merchant: merchantName,
              arbitrateByMs: verified.params.arbitrateBy * 1000,
              refundedAmount: v.refundedAmount,
              stranded,
              nowMs,
            })}
            merchantPubkey={v.merchant.pubkey}
            notice={notice ? NOTICE_TEXT[notice] : null}
            merchant={merchantName}
            description={v.description}
            items={v.items}
            refundedItems={
              v.status === "refunded"
                ? refundBreakdown(v.items, v.refundedItems, v.refundedAmount, rated ?? undefined)
                : null
            }
            amount={verified.params.amount}
            price={price}
            unit={receiptUnit}
            rate={goodRate}
            unitSwitch={
              price &&
              goodRate && (
                <AmountUnitSwitch
                  currency={price.currency}
                  unit={receiptUnit}
                  onChange={chooseUnit}
                />
              )
            }
            refundedAmount={v.refundedAmount}
            dateLabel={record ? formatWhen(record.registeredAt * 1000) : null}
            reference={v.reference}
          >
            <ReceiptOrderSection
              pdfData={codeCard?.pdfData ?? null}
              refundsToWallet={!refundsToBuyerKey(verified.params, operator.data)}
              view={v}
              verified={verified}
              privateKey={key.privateKey}
              merchant={merchantName}
              nowMs={nowMs}
            />
          </ReceiptTicket>
          {v.successUrl && (
            <Button asChild className="sm:self-center">
              <a href={withPaymentId(v.successUrl, v.id)}>Return to {merchantName}</a>
            </Button>
          )}
          <ReceiptBody
            view={v}
            verified={verified}
            privateKey={key.privateKey}
            operator={operator.data}
            merchant={merchantName}
            nowMs={nowMs}
            chat={showsDisputeChat({ disputeOpened: v.disputeOpened, status, coin: seen })}
            typedCode={unlock.source === "code"}
            onLock={unlock.lock}
          />
          <ReceiptCheckedNote
            refundAddress={contract.buyerRefundAddress}
            startedHere={stored !== null}
            refundSigned={signedRefund !== null}
          />
        </div>
      ) : (
        <Skeleton className="h-64 w-full" />
      )
    )
    .exhaustive();

  // A bad rate: a Lightning payment made before may still land in the buyer's own wallet.
  const heldFunds = (
    <>
      {lnFunds ||
        (lnKey && (
          <RefundWalletBody
            paymentId={id}
            wallet={lnWallet}
            expected={lightning.activity !== "none"}
            held
          />
        ))}
      {codeCard && <ReceiptCodeCard code={codeCard.code} pdfData={codeCard.pdfData} />}
    </>
  );

  // What sits under the paper receipt of a stage before the payment: money and the receipt code.
  const below = match(stage)
    // Blocked for its rate, or over since: the money and the code stay in reach.
    .with({ kind: "blocked" }, { kind: "expired" }, () => (badRate ? heldFunds : null))
    .with({ kind: "lightning-late" }, () => (
      <>
        {lnFunds}
        {codeCard && <ReceiptCodeCard code={codeCard.code} pdfData={codeCard.pdfData} />}
      </>
    ))
    .with({ kind: "pay" }, () =>
      lnFunds && !codeUnreadable ? (
        <>
          {lnFunds}
          {/* The code is the only key to money waiting in the payment wallet. */}
          {codeCard && <ReceiptCodeCard code={codeCard.code} pdfData={codeCard.pdfData} />}
        </>
      ) : null
    )
    .with({ kind: "already-paid" }, () => (
      <>
        {verified && key && operator.data && (
          <ReceiptRefundWalletCard
            paymentId={id}
            verified={verified}
            operator={operator.data}
            privateKey={key.privateKey}
            status="refunded"
          />
        )}
        {codeCard && <ReceiptCodeCard code={codeCard.code} pdfData={codeCard.pdfData} />}
      </>
    ))
    .with(
      { kind: "underpaid" },
      { kind: "unconfirmed" },
      { kind: "arriving" },
      { kind: "stranded" },
      () => (
        <>
          {v && verified && key && operator.data && (
            <ReceiptSections
              reportHere
              view={v}
              verified={verified}
              privateKey={key.privateKey}
              operator={operator.data}
              merchant={merchantName}
              nowMs={nowMs}
            />
          )}
          {codeCard && (
            <ReceiptCodeCard
              code={codeCard.code}
              pdfData={codeCard.pdfData}
              refundsToWallet={record?.refundTo === "external"}
            />
          )}
        </>
      )
    )
    .otherwise(() => null);

  return (
    <div className="flex flex-col gap-4">
      {showsRateWarning(stage, badRate) && <ExchangeRateWarning />}
      {v && onTicket ? (
        <CheckoutTicket
          merchantPubkey={v.merchant.pubkey}
          merchant={merchantName}
          description={v.description}
          items={v.items}
          amount={price ? ticketAmount : (verified?.params.amount ?? v.amount)}
          price={price}
          unit={ticketUnit}
          status={v.status}
          checked={verified !== null && !badRate}
        >
          {content}
        </CheckoutTicket>
      ) : (
        content
      )}
      {below}
      {!SHOWS_ACTIONS.includes(stage.kind) && ownFunds}
      {v?.cancelUrl && showBack && (
        <Button variant="ghost" action="muted" size="sm" asChild>
          <a href={v.cancelUrl}>Back to {merchantName}</a>
        </Button>
      )}
    </div>
  );
}

/** The actions on the coin and the refund wallet (shared by the receipt and the underpaid view). */
function ReceiptSections({
  view,
  verified,
  privateKey,
  operator,
  merchant,
  nowMs,
  reportHere = false,
}: {
  /** "Report a problem" goes here: there is no paper receipt above to offer it. */
  reportHere?: boolean;
  view: ReceiptView;
  verified: VerifiedPayment;
  privateKey: string;
  operator: OperatorInfo;
  merchant: string;
  nowMs: number;
}) {
  return (
    <>
      <ReceiptReleaseCard
        view={view}
        verified={verified}
        privateKey={privateKey}
        merchant={merchant}
        nowMs={nowMs}
        reportHere={reportHere}
      />
      <ReceiptRefundWalletCard
        paymentId={view.id}
        verified={verified}
        operator={operator}
        privateKey={privateKey}
        status={view.status}
      />
    </>
  );
}

/**
 * Under the paper receipt: the chat once a problem was reported, trouble with the coin, the refund
 * wallet only when it matters, and how to lock a receipt opened with a typed code.
 */
function ReceiptBody({
  view,
  verified,
  privateKey,
  operator,
  merchant,
  nowMs,
  chat,
  typedCode,
  onLock,
}: {
  view: CheckoutView;
  verified: VerifiedPayment;
  privateKey: string;
  operator: OperatorInfo;
  merchant: string;
  nowMs: number;
  /** The payment is under review (`showsDisputeChat`). */
  chat: boolean;
  typedCode: boolean;
  onLock: () => void;
}) {
  return (
    <>
      {chat && (
        <DisputeChatThread
          paymentId={view.id}
          privateKey={privateKey}
          merchant={verified.params.merchantPk}
          buyer={verified.params.buyerPk}
          arbiter={verified.params.arbiterPk}
        />
      )}
      <ReceiptSections
        reportHere={false}
        view={view}
        verified={verified}
        privateKey={privateKey}
        operator={operator}
        merchant={merchant}
        nowMs={nowMs}
      />
      {typedCode && (
        <div className="flex flex-col items-center gap-1 pt-2 text-center">
          <Button type="button" variant="ghost" action="muted" size="sm" onClick={onLock}>
            <Lock />
            Lock this receipt
          </Button>
          <p className="text-xs text-muted-foreground">
            You opened it with your receipt code. Locking forgets the code on this device; you will
            need it to open the receipt again.
          </p>
        </div>
      )}
    </>
  );
}
