"use client";

import { use, useEffect, useMemo, useState } from "react";
import { isAxiosError } from "axios";
import { Clock, KeyRound, Loader2, ShieldAlert, ShieldCheck, TriangleAlert } from "lucide-react";
import { match } from "ts-pattern";

import { CheckoutPayStep } from "@/components/checkout-pay-step";
import { DisputeChatThread } from "@/components/dispute-chat-thread";
import { ExpiryBar } from "@/components/expiry-bar";
import { Identicon } from "@/components/identicon";
import { LightningPanel, PaymentMethods } from "@/components/lightning-panel";
import { PaymentStatusBadge, STATUS_LABELS } from "@/components/payment-status-badge";
import { ReceiptCodeCard } from "@/components/receipt-code-card";
import { ReceiptCodeForm } from "@/components/receipt-code-form";
import { ReceiptRefundOfferCard } from "@/components/receipt-refund-offer-card";
import { ReceiptRefundWalletCard, RefundWalletBody } from "@/components/receipt-refund-wallet-card";
import { ReceiptReleaseCard } from "@/components/receipt-release-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useStartPayment,
  useCheckoutKeys,
  useCheckoutView,
  useContractVerification,
  useGatewayConfig,
  useOperatorInfo,
  useReceiptUnlock,
  type CheckoutView,
} from "@/hooks/checkout";
import { useLightningPayment } from "@/hooks/lightning";
import { useRefundWallet } from "@/hooks/refund-wallet";
import type { OperatorInfo } from "@/lib/ark/operator";
import { samePubkey } from "@/lib/auth/verify-signed-action";
import { findCheckoutKey, type CheckoutKeyRecord } from "@/lib/checkout-key";
import { MISMATCH_LABELS, type VerifiedPayment } from "@/lib/contract/verify";
import { LIGHTNING_ENABLED } from "@/lib/lightning/config";
import { lightningOffered } from "@/lib/lightning/guards";
import { payPageStage, type PayPageStage, type VerificationState } from "@/lib/pay-page-stage";
import { linkTtlLabel } from "@/lib/payment-link";
import { receiptActsOnCoin, type PaymentStatus } from "@/lib/payment-status";
import { receiptCodeCardData } from "@/lib/receipt-pdf";
import { refundsToBuyerKey } from "@/lib/refund-wallet";
import { formatPrice } from "@/lib/utils";

/** "6 days 23 hours", "45 minutes": the time left until `ms`, or null when it has passed. */
function timeLeft(ms: number): string | null {
  const s = Math.floor((ms - Date.now()) / 1000);
  if (s <= 0) return null;
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const days = Math.floor(s / 86_400);
  const hours = Math.floor((s % 86_400) / 3_600);
  if (days > 0) return `${unit(days, "day")} ${unit(hours, "hour")}`;
  if (hours > 0) return unit(hours, "hour");
  return unit(Math.max(1, Math.floor(s / 60)), "minute");
}

function withPaymentId(url: string, id: string): string {
  try {
    const target = new URL(url);
    target.searchParams.set("payment_id", id);
    return target.toString();
  } catch {
    return url;
  }
}

/**
 * The buyer's single page, from checkout to receipt (`/pay/<id>`). The buyer is registered
 * automatically; the key comes from this browser's `pay:<id>` record or a typed receipt code
 * (`useReceiptUnlock`), never from a server. Every gate fails closed: the QR is rendered only
 * from a `verifyPaymentContract` result that is `ok` for a contract registered with the buyer's
 * own key, and nothing is signed for an unverified contract.
 */
export function PaymentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const view = useCheckoutView(id);
  const gateway = useGatewayConfig();
  const operator = useOperatorInfo();
  const unlock = useReceiptUnlock(id, view.data?.contract?.buyerPubkey);
  const local = useCheckoutKeys(id);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const contract = view.data?.contract ?? null;
  const key = unlock.key;
  const ours = Boolean(key && contract && samePubkey(key.pubkey, contract.buyerPubkey));
  const stored = key ? findCheckoutKey(local.records, key.pubkey) : null;

  const record = useMemo((): CheckoutKeyRecord | null => {
    if (!ours || !key || !contract || !gateway.data) return null;
    if (stored) return stored;
    const claimAt = contract.claimAt ? Math.floor(Date.parse(contract.claimAt) / 1000) : null;
    if (claimAt === null) return null;
    return {
      pubkey: key.pubkey,
      refundAddress: contract.buyerRefundAddress,
      registeredAt: claimAt - gateway.data.config.timing.disputeWindowSec,
    };
  }, [ours, key, contract, gateway.data, stored]);

  const verification = useContractVerification({
    view: view.data,
    gateway: gateway.data,
    operator: operator.data,
    record,
    // A code-derived key's refund address is its own wallet (`verifyPaymentContract` checks it).
    refundToBuyerKey: unlock.source === "code" || stored?.kind === "code",
  });
  const verified: VerifiedPayment | null = ours && verification.data?.ok ? verification.data : null;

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
  const v = view.data;
  const startPayment = useStartPayment(id, { operator: operator.data });

  // Lightning lives at page level: the swap client must survive `pay` -> `lightning-late`. Its wallet
  // is off once the payment has a coin, before `ManageCards` starts its own for the same key.
  const unpaid =
    Boolean(contract) &&
    (v?.status === "awaiting_payment" || v?.status === "expired") &&
    v.paidAmount === null;
  const lnKey =
    LIGHTNING_ENABLED &&
    key &&
    verified &&
    operator.data &&
    unpaid &&
    refundsToBuyerKey(verified.params, operator.data)
      ? key.privateKey
      : null;
  const lnWallet = useRefundWallet(lnKey);
  const lightning = useLightningPayment({
    paymentId: id,
    verified: lnKey ? verified : null,
    wallet: lnWallet.wallet,
    walletSats: lnWallet.balance.data?.available ?? null,
    dust: operator.data?.dust ?? 0,
    nowMs,
  });
  const stage: PayPageStage = payPageStage({
    viewError: view.isError
      ? isAxiosError(view.error) && view.error.response?.status === 404
        ? "not-found"
        : "unreachable"
      : null,
    depsError: gateway.isError || operator.isError,
    loaded: Boolean(v && gateway.data && operator.data && unlock.loaded && local.loaded),
    status: (v?.status ?? "created") as PaymentStatus,
    paidAmount: v?.paidAmount ?? null,
    expiresAtMs: v ? Date.parse(v.expiresAt) : Number.NaN,
    nowMs,
    hasContract: Boolean(contract),
    storageWritable: local.writable,
    arbiterTrusted: gateway.data ? Boolean(gateway.data.trusted) : true,
    registerStarted: startPayment.started,
    registerFailed: startPayment.failed,
    key: key && unlock.source ? { source: unlock.source, ours } : null,
    hasLocalRecord: stored !== null,
    verification: verificationState,
    claimAtSec: verified
      ? verified.params.claimAt
      : contract?.claimAt
        ? Math.floor(Date.parse(contract.claimAt) / 1000)
        : null,
    disputeWindowSec: timing?.disputeWindowSec ?? 0,
    payWindowSec: timing?.payWindowSec ?? 0,
    lightning: lightning.activity,
  });

  // Building the card data re-verifies the payout signature: once per input, not per poll.
  const codeCard = useMemo(
    () =>
      v && verified && stored?.code
        ? receiptCodeCardData(v, verified, stored, window.location.origin)
        : null,
    [v, verified, stored]
  );

  const lnFunds = lightning.activity === "funds-waiting" && verified && (
    <RefundWalletBody
      paymentId={id}
      wallet={lnWallet}
      completePayment={{
        amount: verified.params.amount,
        onComplete: lightning.complete,
        pending: lightning.completing,
      }}
    />
  );

  const merchantName = verified?.displayName ?? v?.merchant.displayName ?? "the merchant";
  const showBack =
    stage.kind === "start" ||
    stage.kind === "registering" ||
    stage.kind === "pay" ||
    stage.kind === "expired" ||
    (stage.kind === "locked" && stage.unpaid);

  return (
    <div className="space-y-6">
      {v && <PaymentSummary view={v} verified={verified} local={stored !== null} />}
      {ours && unlock.source === "code" && (
        <Button type="button" variant="outline" size="sm" onClick={unlock.lock}>
          Lock receipt
        </Button>
      )}
      {match(stage)
        .with({ kind: "loading" }, () => <Skeleton className="h-64 w-full" />)
        .with({ kind: "error" }, ({ reason }) => (
          <Alert action="negative">
            <TriangleAlert />
            <AlertTitle>
              {match(reason)
                .with("not-found", () => "Payment not found")
                .with("unreachable", () => "Could not load this payment")
                .with("cannot-verify", () => "Cannot verify this payment right now")
                .exhaustive()}
            </AlertTitle>
            <AlertDescription>
              {match(reason)
                .with("not-found", () => "Check the link the merchant gave you.")
                .with(
                  "unreachable",
                  () => "The gateway did not answer. Try again later; do not pay meanwhile."
                )
                .with("cannot-verify", () =>
                  operator.isError
                    ? "The Arkade operator could not be reached from this browser. Try again later."
                    : "The gateway configuration could not be loaded. Try again later."
                )
                .exhaustive()}
            </AlertDescription>
          </Alert>
        ))
        .with({ kind: "storage" }, () => (
          <Alert action="negative">
            <TriangleAlert />
            <AlertTitle>This browser cannot keep your payment key</AlertTitle>
            <AlertDescription>
              The checkout stores a key for this payment in this browser. Storage is disabled
              (private mode or browser settings): open the link in a regular window.
            </AlertDescription>
          </Alert>
        ))
        .with({ kind: "arbiter" }, () => (
          <Alert action="negative">
            <ShieldAlert />
            <AlertTitle>Payment blocked: the arbiter key changed</AlertTitle>
            <AlertDescription>
              {gateway.data?.arbiter?.status === "mismatch" ? (
                <>
                  <p>
                    This browser trusts the arbiter key{" "}
                    <span className="font-mono break-all">{gateway.data.arbiter.pinned}</span>, but
                    the gateway now reports{" "}
                    <span className="font-mono break-all">{gateway.data.arbiter.seen}</span>.
                  </p>
                  <p>
                    The arbiter decides disputes, so this payment cannot be verified. Contact the
                    merchant before paying.
                  </p>
                </>
              ) : (
                <p>The gateway did not report an arbiter key this browser can trust.</p>
              )}
            </AlertDescription>
          </Alert>
        ))
        .with({ kind: "start" }, () => (
          <div className="space-y-3">
            <Button
              type="button"
              size="lg"
              className="w-full"
              onClick={startPayment.start}
              disabled={!operator.data}
            >
              Pay now
            </Button>
            <p className="text-center text-sm text-muted-foreground">
              You will have {linkTtlLabel(Math.round((timing?.payWindowSec ?? 0) / 60))} to pay.
            </p>
          </div>
        ))
        .with({ kind: "registering" }, () => (
          <Alert action="muted">
            <Loader2 className="animate-spin" />
            <AlertTitle>Preparing your payment…</AlertTitle>
            <AlertDescription>
              Creating your payment key and the contract in this browser.
            </AlertDescription>
          </Alert>
        ))
        .with({ kind: "register-failed" }, ({ final }) =>
          final ? (
            <Alert action="negative">
              <TriangleAlert />
              <AlertTitle>This payment link is no longer valid</AlertTitle>
              <AlertDescription>
                Nothing was paid. Ask the merchant for a new payment link.
              </AlertDescription>
            </Alert>
          ) : (
            <Alert action="negative">
              <TriangleAlert />
              <AlertTitle>Could not start the payment</AlertTitle>
              <AlertDescription>
                <p>Nothing was paid. Try again, or ask the merchant for a new payment link.</p>
                <Button type="button" variant="outline" size="sm" onClick={startPayment.retry}>
                  Try again
                </Button>
              </AlertDescription>
            </Alert>
          )
        )
        .with({ kind: "expired" }, () => (
          <Alert action="muted">
            <Clock />
            <AlertTitle>This payment link has expired</AlertTitle>
            <AlertDescription>
              Ask the merchant for a new payment link. Do not pay.
            </AlertDescription>
          </Alert>
        ))
        .with({ kind: "lightning-late" }, () => (
          <div className="space-y-6">
            <Alert action="muted">
              <Clock />
              <AlertTitle>The pay window ended</AlertTitle>
              <AlertDescription>
                If you already paid the Lightning invoice, keep this page open: the payment
                completes here. Do not pay again.
              </AlertDescription>
            </Alert>
            <LightningPanel
              stage={lightning.stage}
              amount={verified?.params.amount ?? 0}
              nowMs={nowMs}
              late
              fundsWaiting={lightning.activity === "funds-waiting"}
              onCreate={lightning.createInvoice}
              onComplete={lightning.complete}
              completing={lightning.completing}
            />
            {lnFunds}
            {codeCard && <ReceiptCodeCard code={codeCard.code} pdfData={codeCard.pdfData} />}
          </div>
        ))
        .with({ kind: "locked" }, ({ unpaid }) => (
          <div className="space-y-3">
            <Alert action="muted">
              <KeyRound />
              <AlertTitle>
                {unpaid ? "Started on another device" : "Receipt code needed"}
              </AlertTitle>
              <AlertDescription>
                {unpaid
                  ? "This payment was started on another device. Enter its receipt code to continue there, or ask the merchant for a new payment link."
                  : "Enter your receipt code to manage this payment."}
              </AlertDescription>
            </Alert>
            <ReceiptCodeForm onSubmit={unlock.unlockWithCode} />
          </div>
        ))
        .with({ kind: "wrong-key" }, () => (
          <div className="space-y-3">
            <Alert action="negative">
              <KeyRound />
              <AlertTitle>This code is not this payment&apos;s</AlertTitle>
              <AlertDescription>
                The code does not match the buyer key of this payment&apos;s contract. Check that
                you used the receipt code saved for this payment.
              </AlertDescription>
            </Alert>
            <ReceiptCodeForm onSubmit={unlock.unlockWithCode} />
          </div>
        ))
        .with({ kind: "verifying" }, () => (
          <Alert action="muted">
            <Loader2 className="animate-spin" />
            <AlertTitle>Verifying the contract in this browser…</AlertTitle>
            <AlertDescription>
              Re-deriving the address and checking every term against signed evidence.
            </AlertDescription>
          </Alert>
        ))
        .with({ kind: "blocked" }, ({ mismatches }) => (
          <Alert action="negative">
            <ShieldAlert />
            <AlertTitle>Payment blocked: the contract failed verification</AlertTitle>
            <AlertDescription>
              <p>Do not pay. The contract the gateway returned does not match the evidence:</p>
              <ul className="list-disc pl-5">
                {mismatches.map((name) => (
                  <li key={name}>{MISMATCH_LABELS[name] ?? name}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        ))
        .with({ kind: "unverifiable" }, () => (
          <Alert action="negative">
            <ShieldAlert />
            <AlertTitle>Payment blocked: the contract could not be verified</AlertTitle>
            <AlertDescription>
              Verification in this browser did not complete, so no payment address is shown. Reload
              the page to try again; do not pay meanwhile.
            </AlertDescription>
          </Alert>
        ))
        .with({ kind: "pay" }, ({ remainingMs }) =>
          // Built only from the verified result (re-derived address, verified amount).
          v && verified && contract && timing ? (
            stored?.code && !codeCard ? (
              <Alert action="negative">
                <ShieldAlert />
                <AlertTitle>Your receipt code could not be shown</AlertTitle>
                <AlertDescription>
                  Your receipt code could not be read in this browser, so the payment address is not
                  shown. Use the receipt code you saved, or ask the merchant for a new payment link.
                </AlertDescription>
              </Alert>
            ) : (
              <div className="space-y-6">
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
                    />
                  }
                />
                {lnFunds}
                {codeCard && <ReceiptCodeCard code={codeCard.code} pdfData={codeCard.pdfData} />}
              </div>
            )
          ) : (
            <Skeleton className="h-64 w-full" />
          )
        )
        .with({ kind: "pay-blocked" }, () => (
          <Alert action="negative">
            <ShieldAlert />
            <AlertTitle>Payment blocked: the contract failed verification</AlertTitle>
            <AlertDescription>
              <p>Do not pay from this browser:</p>
              <ul className="list-disc pl-5">
                <li>{MISMATCH_LABELS.claimAt ?? "claimAt"}</li>
              </ul>
              <p>
                This browser has no record of the checkout, and the dispute window of this contract
                started earlier than an open checkout allows. Pay from the browser where you started
                the checkout, or ask the merchant for a new payment link.
              </p>
            </AlertDescription>
          </Alert>
        ))
        .with({ kind: "underpaid" }, () => (
          <div className="space-y-6">
            <Alert action="negative">
              <TriangleAlert />
              <AlertTitle>Underpaid: contact the merchant</AlertTitle>
              <AlertDescription>
                <p>
                  Do not pay again; contact the merchant. A second payment would not complete this
                  one.
                </p>
                <p>
                  The merchant can refund it to your refund address, or it settles to the merchant
                  after the dispute window. Keep your receipt code.
                </p>
              </AlertDescription>
            </Alert>
            {codeCard && <ReceiptCodeCard code={codeCard.code} pdfData={codeCard.pdfData} />}
            {v && verified && key && operator.data && contract && (
              <ManageCards
                view={v}
                verified={verified}
                privateKey={key.privateKey}
                operator={operator.data}
                local={stored !== null}
                refundAddress={contract.buyerRefundAddress}
              />
            )}
          </div>
        ))
        .with({ kind: "manage" }, () => (
          <div className="space-y-6">
            {v?.successUrl && (
              <Button asChild>
                <a href={withPaymentId(v.successUrl, v.id)}>Return to {merchantName}</a>
              </Button>
            )}
            {codeCard && <ReceiptCodeCard code={codeCard.code} pdfData={codeCard.pdfData} />}
            {v && verified && key && operator.data && contract && (
              <ManageCards
                view={v}
                verified={verified}
                privateKey={key.privateKey}
                operator={operator.data}
                local={stored !== null}
                refundAddress={contract.buyerRefundAddress}
              />
            )}
          </div>
        ))
        .exhaustive()}
      {v?.cancelUrl && showBack && (
        <Button variant="ghost" action="muted" size="sm" asChild>
          <a href={v.cancelUrl}>Back to {merchantName}</a>
        </Button>
      )}
    </div>
  );
}

/** What the verified buyer can do with the coin: release, partial refund, refund wallet, chat. */
function ManageCards({
  view,
  verified,
  privateKey,
  operator,
  local,
  refundAddress,
}: {
  view: CheckoutView;
  verified: VerifiedPayment;
  privateKey: string;
  operator: OperatorInfo;
  local: boolean;
  refundAddress: string;
}) {
  return (
    <>
      {local ? (
        <Alert action="positive">
          <ShieldCheck />
          <AlertTitle>Verified in this browser</AlertTitle>
          <AlertDescription>
            Checked against the key, refund address and time this browser registered at checkout.
          </AlertDescription>
        </Alert>
      ) : (
        <Alert action="positive">
          <ShieldCheck />
          <AlertTitle>Contract verified against your receipt key</AlertTitle>
          <AlertDescription>
            The contract is checked against the key from your receipt code. This browser has no
            record of the checkout, so the refund address and the dispute deadline are as reported
            by the gateway: not verified by this browser. Check that the refund address is yours:{" "}
            <span className="font-mono text-xs break-all">{refundAddress}</span>
          </AlertDescription>
        </Alert>
      )}
      {view.refundOffer && (view.status === "paid" || view.status === "disputed") && (
        <ReceiptRefundOfferCard view={view} verified={verified} privateKey={privateKey} />
      )}
      {receiptActsOnCoin(view.status as PaymentStatus, view.paidAmount) ? (
        <ReceiptReleaseCard view={view} verified={verified} privateKey={privateKey} />
      ) : (
        <p className="text-sm text-muted-foreground">
          This payment is {STATUS_LABELS[view.status as PaymentStatus].toLowerCase()}: there is
          nothing to sign with this receipt.
        </p>
      )}
      <ReceiptRefundWalletCard
        paymentId={view.id}
        verified={verified}
        operator={operator}
        privateKey={privateKey}
      />
      {view.disputeOpened && (
        <DisputeChatThread
          paymentId={view.id}
          privateKey={privateKey}
          merchant={verified.params.merchantPk}
          buyer={verified.params.buyerPk}
        />
      )}
    </>
  );
}

/** What was paid, to whom, and when it settles. Values are the verified contract's once verified. */
function PaymentSummary({
  view,
  verified,
  local,
}: {
  view: CheckoutView;
  verified: VerifiedPayment | null;
  /** The verification used this browser's checkout record (refund address, deadline). */
  local: boolean;
}) {
  const claimAt = verified
    ? verified.params.claimAt * 1000
    : view.contract?.claimAt
      ? Date.parse(view.contract.claimAt)
      : null;
  const amount = verified?.params.amount ?? view.amount;
  const left = claimAt === null ? null : timeLeft(claimAt);
  const underpaid =
    view.paidAmount !== null && (view.status === "awaiting_payment" || view.status === "expired");

  return (
    <Card>
      <CardHeader className="flex flex-row items-center gap-4">
        <Identicon value={view.merchant.pubkey} size={48} />
        <div className="min-w-0 space-y-1">
          <CardTitle className="flex flex-wrap items-center gap-2">
            Payment · {verified?.displayName ?? view.merchant.displayName}
            {verified ? (
              <Badge action="positive" variant="outline">
                {local ? "verified" : "key verified"}
              </Badge>
            ) : (
              <Badge action="muted" variant="outline">
                not verified
              </Badge>
            )}
          </CardTitle>
          <CardDescription className="font-mono text-xs break-all">{view.id}</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        <p className="text-pretty">{view.description}</p>
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-3xl font-semibold">{formatPrice(amount)}</p>
          <PaymentStatusBadge status={view.status as PaymentStatus} />
        </div>
        {view.status === "refunded" && view.refundedAmount !== null && (
          <p className="text-sm text-muted-foreground">
            Refunded: {formatPrice(view.refundedAmount)} went back to your refund address.
          </p>
        )}
        {underpaid && (
          <p className="text-sm text-negative">
            Received {formatPrice(view.paidAmount!)} of {formatPrice(amount)}: underpaid. Do not pay
            again; contact the merchant, who can refund it.
          </p>
        )}
        {claimAt !== null && view.status === "paid" && (
          <p className="text-sm text-muted-foreground">
            {left
              ? `Released to the merchant automatically in ${left} (${new Date(claimAt).toLocaleString("en-US")}), unless you release it earlier.`
              : "The dispute window has ended: the payment is released to the merchant."}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
