"use client";

import { use, useMemo } from "react";
import { isAxiosError } from "axios";
import {
  Clock,
  Eye,
  KeyRound,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { match } from "ts-pattern";

import { CheckoutPayStep } from "@/components/checkout-pay-step";
import { DisputeChatThread } from "@/components/dispute-chat-thread";
import { Identicon } from "@/components/identicon";
import { PaymentStatusBadge, STATUS_LABELS } from "@/components/payment-status-badge";
import { ReceiptCodeForm } from "@/components/receipt-code-form";
import { ReceiptCodeStep } from "@/components/receipt-code-step";
import { ReceiptLinkStep } from "@/components/receipt-link-step";
import { ReceiptRefundOfferCard } from "@/components/receipt-refund-offer-card";
import { ReceiptRefundWalletCard } from "@/components/receipt-refund-wallet-card";
import { ReceiptReleaseCard } from "@/components/receipt-release-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  confirmReceiptSaved,
  useCheckoutKeys,
  useCheckoutView,
  useContractVerification,
  useGatewayConfig,
  useOperatorInfo,
  useReceiptUnlock,
  type CheckoutView,
} from "@/hooks/checkout";
import { samePubkey } from "@/lib/auth/verify-signed-action";
import { findCheckoutKey, type CheckoutKeyRecord } from "@/lib/checkout-key";
import { MISMATCH_LABELS, type VerifiedPayment } from "@/lib/contract/verify";
import { receiptActsOnCoin, receiptPayStage, type PaymentStatus } from "@/lib/payment-status";
import { receiptPayGate } from "@/lib/receipt-pay-gate";
import { receiptCodeStepData } from "@/lib/receipt-pdf";
import { formatPrice } from "@/lib/utils";

/** This browser's clock, unix seconds. */
function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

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

/**
 * The buyer's receipt (spec 7.5). The key comes from this browser's checkout record, a legacy `#k=` fragment or a typed code (`useReceiptUnlock`), never from
 * a server; without it the page is read-only. With it, the contract is verified in this browser
 * before anything can be signed: against this browser's checkout record when it has one, else
 * against the key alone, with the refund address and dispute deadline as the gateway reports them
 * (the page says so: this browser cannot verify those). The release card is shown only while the
 * coin can still move (`receiptActsOnCoin`).
 */
export function Receipt({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const view = useCheckoutView(id);
  const gateway = useGatewayConfig();
  const operator = useOperatorInfo();
  const unlock = useReceiptUnlock(id, view.data?.contract?.buyerPubkey);
  const local = useCheckoutKeys(id);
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
    // `kind` survives saving the code, so the verification does not re-run then.
    refundToBuyerKey: unlock.source === "code" || stored?.kind === "code",
  });
  const verifiedResult = ours && verification.data?.ok ? verification.data : null;
  // A local record that still holds its code: the "save your receipt code" step comes first.
  // Memoised: building it re-verifies the payout signature, and the view is polled.
  const codeStep = useMemo(
    () =>
      view.data && verifiedResult && unlock.source === "local" && stored?.code
        ? receiptCodeStepData(view.data, verifiedResult, stored, window.location.origin)
        : null,
    [view.data, verifiedResult, unlock.source, stored]
  );

  if (view.isError) {
    return (
      <Alert action="negative">
        <TriangleAlert />
        <AlertTitle>
          {isAxiosError(view.error) && view.error.response?.status === 404
            ? "Payment not found"
            : "Could not load this payment"}
        </AlertTitle>
        <AlertDescription>Check the link, or try again later.</AlertDescription>
      </Alert>
    );
  }
  if (!view.data || !unlock.loaded || !local.loaded) return <Skeleton className="h-64 w-full" />;
  const v = view.data;
  const verified = verifiedResult;
  const payStage = receiptPayStage(v.status as PaymentStatus, v.paidAmount, v.pastExpiry);
  const payGate = gateway.data
    ? receiptPayGate({
        source: unlock.source,
        record: stored,
        status: v.status as PaymentStatus,
        paidAmount: v.paidAmount,
        pastExpiry: v.pastExpiry,
        claimAt: contract?.claimAt ? Math.floor(Date.parse(contract.claimAt) / 1000) : null,
        disputeWindowSec: gateway.data.config.timing.disputeWindowSec,
        checkoutTtlSec: gateway.data.config.timing.checkoutTtlSec,
        nowSec: nowSeconds(),
      })
    : payStage;
  const expiredAlert = (
    <Alert action="muted">
      <Clock />
      <AlertTitle>This checkout has expired</AlertTitle>
      <AlertDescription>Ask the merchant for a new payment link. Do not pay.</AlertDescription>
    </Alert>
  );

  return (
    <div className="space-y-6">
      <ReceiptSummary view={v} verified={verified} local={Boolean(stored)} />
      {contract && !ours && <ReceiptCodeForm onSubmit={unlock.unlockWithCode} />}
      {ours && (unlock.source === "code" || unlock.source === "legacy-link") && (
        <Button type="button" variant="outline" size="sm" onClick={unlock.lock}>
          Lock receipt
        </Button>
      )}
      {match({ key: Boolean(key), ours, contract: Boolean(contract) })
        .with({ contract: false }, () =>
          payStage === "expired" ? (
            expiredAlert
          ) : (
            <Alert action="muted">
              <AlertTitle>Nothing was paid with this link yet</AlertTitle>
              <AlertDescription>The checkout has not been started.</AlertDescription>
            </Alert>
          )
        )
        .with({ key: false }, () => (
          <Alert action="muted">
            <Eye />
            <AlertTitle>Read-only receipt</AlertTitle>
            <AlertDescription>
              Enter the receipt code you saved at checkout to release the payment, dispute it or
              renew it.
            </AlertDescription>
          </Alert>
        ))
        .with({ ours: false }, () =>
          unlock.source === "code" ? (
            <Alert action="negative">
              <KeyRound />
              <AlertTitle>This code is not this payment&apos;s</AlertTitle>
              <AlertDescription>
                The code does not match the buyer key of this payment&apos;s contract. Check that
                you used the receipt code saved for this payment.
              </AlertDescription>
            </Alert>
          ) : (
            <Alert action="negative">
              <KeyRound />
              <AlertTitle>This receipt key is not this payment&apos;s</AlertTitle>
              <AlertDescription>
                The key in the link does not match the buyer key of this payment&apos;s contract.
                Check that you opened the receipt link you saved for this payment.
              </AlertDescription>
            </Alert>
          )
        )
        .otherwise(() =>
          gateway.isError || operator.isError ? (
            <Alert action="negative">
              <ShieldAlert />
              <AlertTitle>Cannot verify this payment right now</AlertTitle>
              <AlertDescription>
                The gateway configuration or the Arkade operator could not be reached. Try again
                later.
              </AlertDescription>
            </Alert>
          ) : gateway.data && !gateway.data.trusted ? (
            <Alert action="negative">
              <ShieldAlert />
              <AlertTitle>The arbiter key changed</AlertTitle>
              <AlertDescription>
                This browser trusts another arbiter key than the gateway reports: nothing can be
                signed here.
              </AlertDescription>
            </Alert>
          ) : verification.isPending ? (
            <Alert action="muted">
              <Loader2 className="animate-spin" />
              <AlertTitle>Verifying the contract in this browser…</AlertTitle>
            </Alert>
          ) : verification.data && !verification.data.ok && verification.data.mismatches.length ? (
            <Alert action="negative">
              <ShieldAlert />
              <AlertTitle>The contract failed verification</AlertTitle>
              <AlertDescription>
                <p>Nothing can be signed here:</p>
                <ul className="list-disc pl-5">
                  {verification.data.mismatches.map((name) => (
                    <li key={name}>{MISMATCH_LABELS[name] ?? name}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : !verified ? (
            <Alert action="negative">
              <ShieldAlert />
              <AlertTitle>The contract could not be verified</AlertTitle>
              <AlertDescription>Reload the page to try again.</AlertDescription>
            </Alert>
          ) : (
            <>
              {stored ? (
                <Alert action="positive">
                  <ShieldCheck />
                  <AlertTitle>Verified in this browser</AlertTitle>
                  <AlertDescription>
                    Checked against the key, refund address and time this browser registered at
                    checkout.
                  </AlertDescription>
                </Alert>
              ) : (
                <Alert action="positive">
                  <ShieldCheck />
                  <AlertTitle>Contract verified against your receipt key</AlertTitle>
                  <AlertDescription>
                    The contract is checked against the key from your receipt code. This browser has
                    no record of the checkout, so the refund address and the dispute deadline are as
                    reported by the gateway: not verified by this browser. Check that the refund
                    address is yours:{" "}
                    <span className="font-mono text-xs break-all">
                      {contract!.buyerRefundAddress}
                    </span>
                  </AlertDescription>
                </Alert>
              )}
              {v.refundOffer && (v.status === "paid" || v.status === "disputed") && (
                <ReceiptRefundOfferCard view={v} verified={verified} privateKey={key!.privateKey} />
              )}
              {payGate === "save-code" ? (
                codeStep ? (
                  <ReceiptCodeStep
                    code={codeStep.code}
                    pdfData={codeStep.pdfData}
                    onSaved={() => {
                      // Keep the key in memory: saving drops the code from this browser.
                      unlock.unlockWithCode(codeStep.code);
                      confirmReceiptSaved(v.id, stored!.pubkey);
                    }}
                  />
                ) : (
                  <Alert action="negative">
                    <ShieldAlert />
                    <AlertTitle>The receipt code could not be prepared</AlertTitle>
                    <AlertDescription>
                      Reload the page to try again; do not pay meanwhile.
                    </AlertDescription>
                  </Alert>
                )
              ) : payGate === "save-link" ? (
                <ReceiptLinkStep
                  paymentId={v.id}
                  privateKey={stored!.privateKey!}
                  pubkey={stored!.pubkey}
                  onSaved={() => unlock.keepLegacyKey(stored!.privateKey!)}
                />
              ) : payGate === "blocked" ? (
                <Alert action="negative">
                  <ShieldAlert />
                  <AlertTitle>Payment blocked: the contract failed verification</AlertTitle>
                  <AlertDescription>
                    <p>Do not pay from this browser:</p>
                    <ul className="list-disc pl-5">
                      <li>{MISMATCH_LABELS.claimAt ?? "claimAt"}</li>
                    </ul>
                    <p>
                      This browser has no record of the checkout, and the dispute window of this
                      contract started earlier than an open checkout allows. Pay from the browser
                      where you started the checkout, or ask the merchant for a new payment link.
                    </p>
                  </AlertDescription>
                </Alert>
              ) : payGate === "pay" ? (
                // Built only from the verified result (re-derived address, verified amount).
                <CheckoutPayStep verified={verified} refundAddress={contract!.buyerRefundAddress} />
              ) : payGate === "expired" ? (
                expiredAlert
              ) : receiptActsOnCoin(v.status as PaymentStatus, v.paidAmount) ? (
                <ReceiptReleaseCard view={v} verified={verified} privateKey={key!.privateKey} />
              ) : (
                <p className="text-sm text-muted-foreground">
                  This payment is {STATUS_LABELS[v.status as PaymentStatus].toLowerCase()}: there is
                  nothing to sign with this receipt.
                </p>
              )}
              {operator.data && (
                <ReceiptRefundWalletCard
                  verified={verified}
                  operator={operator.data}
                  privateKey={key!.privateKey}
                />
              )}
              {v.disputeOpened && (
                <DisputeChatThread
                  paymentId={v.id}
                  privateKey={key!.privateKey}
                  merchant={verified.params.merchantPk}
                  buyer={verified.params.buyerPk}
                />
              )}
            </>
          )
        )}
    </div>
  );
}

/** What was paid, to whom, and when it settles. Values are the verified contract's once verified. */
function ReceiptSummary({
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
            Receipt · {verified?.displayName ?? view.merchant.displayName}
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
