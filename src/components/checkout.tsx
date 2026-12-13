"use client";

import { use, useMemo } from "react";
import { isAxiosError } from "axios";
import { CircleCheck, Clock, Loader2, ShieldAlert, TriangleAlert } from "lucide-react";
import { match } from "ts-pattern";

import { CheckoutPayStep } from "@/components/checkout-pay-step";
import { CheckoutStartStep } from "@/components/checkout-start-step";
import { Identicon } from "@/components/identicon";
import { ReceiptCodeStep } from "@/components/receipt-code-step";
import { ReceiptLinkStep } from "@/components/receipt-link-step";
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
  type CheckoutView,
} from "@/hooks/checkout";
import type { ArbiterCheck } from "@/lib/arbiter-pin";
import type { OperatorInfo } from "@/lib/ark/operator";
import { findCheckoutKey, type CheckoutKeyRecord } from "@/lib/checkout-key";
import { MISMATCH_LABELS, type GatewayTiming, type VerifiedPayment } from "@/lib/contract/verify";
import { receiptCodeStepData, type ReceiptPdfData } from "@/lib/receipt-pdf";
import { formatPrice } from "@/lib/utils";

const SETTLED = ["paid", "released", "refunded", "disputed", "resolved"];

type Stage =
  | { kind: "loading" }
  | { kind: "error"; title: string; detail: string }
  | { kind: "storage" }
  | { kind: "arbiter"; check: ArbiterCheck | null }
  | { kind: "expired" }
  | { kind: "settled"; status: string }
  | { kind: "underpaid"; paid: number; amount: number }
  | { kind: "start"; operator: OperatorInfo }
  | { kind: "foreign" }
  | { kind: "verifying" }
  | { kind: "blocked"; mismatches: string[] }
  | { kind: "unverifiable" }
  | { kind: "receipt"; privateKey: string; pubkey: string }
  | { kind: "receipt-code"; code: string; pubkey: string; pdfData: ReceiptPdfData }
  | { kind: "pay"; verified: VerifiedPayment; record: CheckoutKeyRecord };

/** "7 days", "3 hours", "15 minutes": a gateway duration in words. */
function duration(seconds: number): string {
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (seconds >= 86_400 && seconds % 86_400 === 0) return unit(seconds / 86_400, "day");
  if (seconds >= 3_600) return unit(Math.round(seconds / 3_600), "hour");
  return unit(Math.max(1, Math.round(seconds / 60)), "minute");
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
 * The hosted checkout (spec 7.3). Every gate below fails closed: the QR is rendered only from a
 * `verifyPaymentContract` result that is `ok`, for a contract registered with THIS browser's key,
 * after the buyer saved the receipt code (legacy: the receipt link). Anything else is a blocking
 * state, never a warning.
 */
export function Checkout({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const view = useCheckoutView(id);
  const gateway = useGatewayConfig();
  const operator = useOperatorInfo();
  const local = useCheckoutKeys(id);
  const contract = view.data?.contract ?? null;
  // Verify only a contract registered with one of this browser's keys, against the values that
  // very attempt sent (refund address, registration time).
  const record = contract ? findCheckoutKey(local.records, contract.buyerPubkey) : null;
  const ours = record !== null;
  const verification = useContractVerification({
    view: view.data,
    gateway: gateway.data,
    operator: operator.data,
    record,
  });
  const verifiedResult = verification.data?.ok ? verification.data : null;
  // The receipt code step's data re-verifies the payout signature: built once per input, not on
  // every render of the polled view.
  const codeStep = useMemo(
    () =>
      view.data && verifiedResult && record?.code
        ? receiptCodeStepData(view.data, verifiedResult, record, window.location.origin)
        : null,
    [view.data, verifiedResult, record]
  );

  const stage: Stage = (() => {
    if (view.isError) {
      return isAxiosError(view.error) && view.error.response?.status === 404
        ? {
            kind: "error",
            title: "Payment not found",
            detail: "Check the link the merchant gave you.",
          }
        : {
            kind: "error",
            title: "Could not load this payment",
            detail: "The gateway did not answer. Try again later; do not pay meanwhile.",
          };
    }
    if (gateway.isError || operator.isError) {
      return {
        kind: "error",
        title: "Cannot verify this payment right now",
        detail: operator.isError
          ? "The Arkade operator could not be reached from this browser. Try again later."
          : "The gateway configuration could not be loaded. Try again later.",
      };
    }
    if (!view.data || !gateway.data || !operator.data || !local.loaded) return { kind: "loading" };
    const v = view.data;
    if (SETTLED.includes(v.status)) return { kind: "settled", status: v.status };
    // A coin arrived but short of the amount: never ask for a second payment (it would be an
    // extra coin), the merchant settles this one.
    if (v.paidAmount !== null && (v.status === "awaiting_payment" || v.status === "expired")) {
      return { kind: "underpaid", paid: v.paidAmount, amount: v.amount };
    }
    if (v.status === "expired" || (v.status === "created" && v.pastExpiry)) {
      return { kind: "expired" };
    }
    if (!local.writable) return { kind: "storage" };
    if (!gateway.data.trusted) return { kind: "arbiter", check: gateway.data.arbiter };
    if (!contract) return { kind: "start", operator: operator.data };
    if (!record) return { kind: "foreign" };
    if (verification.isPending) return { kind: "verifying" };
    const result = verification.data;
    // Verification could not run to a verdict: blocking, but not a claimed mismatch.
    if (verification.isError || !result) return { kind: "unverifiable" };
    if (!result.ok) {
      return result.mismatches.length > 0
        ? { kind: "blocked", mismatches: result.mismatches }
        : { kind: "unverifiable" };
    }
    // The key is still in this browser (legacy private key, or the code it derives from):
    // the buyer has not saved the receipt yet.
    if (record.code) {
      // Fail closed: a stored code that cannot yield the key or the receipt never reaches the QR.
      if (!codeStep) return { kind: "unverifiable" };
      return { kind: "receipt-code", ...codeStep, pubkey: record.pubkey };
    }
    if (record.privateKey) {
      return { kind: "receipt", privateKey: record.privateKey, pubkey: record.pubkey };
    }
    return { kind: "pay", verified: result, record };
  })();

  return (
    <div className="space-y-6">
      {view.data && gateway.data && (
        <CheckoutSummary
          view={view.data}
          timing={gateway.data.config.timing}
          verified={ours && verification.data?.ok ? verification.data : null}
        />
      )}
      {match(stage)
        .with({ kind: "loading" }, () => <Skeleton className="h-64 w-full" />)
        .with({ kind: "error" }, ({ title, detail }) => (
          <Alert action="negative">
            <TriangleAlert />
            <AlertTitle>{title}</AlertTitle>
            <AlertDescription>{detail}</AlertDescription>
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
        .with({ kind: "arbiter" }, ({ check }) => (
          <Alert action="negative">
            <ShieldAlert />
            <AlertTitle>Payment blocked: the arbiter key changed</AlertTitle>
            <AlertDescription>
              {check?.status === "mismatch" ? (
                <>
                  <p>
                    This browser trusts the arbiter key{" "}
                    <span className="font-mono break-all">{check.pinned}</span>, but the gateway now
                    reports <span className="font-mono break-all">{check.seen}</span>.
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
        .with({ kind: "expired" }, () => (
          <Alert action="muted">
            <Clock />
            <AlertTitle>This checkout has expired</AlertTitle>
            <AlertDescription>
              Ask the merchant for a new payment link. Do not pay.
            </AlertDescription>
          </Alert>
        ))
        .with({ kind: "settled" }, ({ status }) => (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <CircleCheck className="text-positive" />
                Payment {status === "paid" ? "received" : status}
              </CardTitle>
              <CardDescription>
                Follow it on the{" "}
                <a href={`/receipt/${id}`} className="underline">
                  receipt page
                </a>{" "}
                with your receipt code. You can close this page.
              </CardDescription>
            </CardHeader>
            {view.data && (
              <CardContent>
                <Button asChild>
                  <a href={withPaymentId(view.data.successUrl, view.data.id)}>
                    Return to the merchant
                  </a>
                </Button>
              </CardContent>
            )}
          </Card>
        ))
        .with({ kind: "underpaid" }, ({ paid, amount }) => (
          <Alert action="negative">
            <TriangleAlert />
            <AlertTitle>Underpaid: contact the merchant</AlertTitle>
            <AlertDescription>
              <p>
                The contract received {formatPrice(paid)} of {formatPrice(amount)}. Do not pay
                again: a second payment would not complete this one.
              </p>
              <p>
                The merchant can refund it to your refund address, or it settles to the merchant
                after the dispute window. Keep your receipt code.
              </p>
            </AlertDescription>
          </Alert>
        ))
        .with({ kind: "start" }, ({ operator: info }) => (
          <CheckoutStartStep paymentId={id} operator={info} />
        ))
        .with({ kind: "foreign" }, () => (
          <Alert action="negative">
            <ShieldAlert />
            <AlertTitle>This checkout was started in another browser</AlertTitle>
            <AlertDescription>
              Its payment key is not in this browser, so the contract cannot be verified here and no
              payment address is shown. Continue where you started, or ask the merchant for a new
              payment link.
            </AlertDescription>
          </Alert>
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
        .with({ kind: "receipt" }, ({ privateKey, pubkey }) => (
          <ReceiptLinkStep paymentId={id} privateKey={privateKey} pubkey={pubkey} />
        ))
        .with({ kind: "receipt-code" }, ({ code, pubkey, pdfData }) => (
          <ReceiptCodeStep
            code={code}
            pdfData={pdfData}
            onSaved={() => confirmReceiptSaved(id, pubkey)}
          />
        ))
        .with({ kind: "pay" }, ({ verified, record: own }) => (
          <CheckoutPayStep verified={verified} refundAddress={own.refundAddress} />
        ))
        .exhaustive()}
      {view.data && ["created", "awaiting_payment"].includes(view.data.status) && (
        <Button variant="ghost" action="muted" size="sm" asChild>
          <a href={view.data.cancelUrl}>Cancel and return to the merchant</a>
        </Button>
      )}
    </div>
  );
}

/**
 * What is being paid. Before verification the merchant name and amounts are the server's claim
 * (marked so); after it they come from the verified contract and the merchant's signed settings.
 */
function CheckoutSummary({
  view,
  timing,
  verified,
}: {
  view: CheckoutView;
  timing: GatewayTiming;
  verified: VerifiedPayment | null;
}) {
  const name = verified?.displayName ?? view.merchant.displayName;
  const amount = verified?.params.amount ?? view.amount;
  const fee = verified?.params.fee ?? view.fee;
  return (
    <Card>
      <CardHeader className="flex flex-row items-center gap-4">
        <Identicon value={view.merchant.pubkey} size={48} />
        <div className="min-w-0 space-y-1">
          <CardTitle className="flex flex-wrap items-center gap-2">
            {name}
            {verified ? (
              <Badge action="positive" variant="outline">
                verified
              </Badge>
            ) : (
              <Badge action="muted" variant="outline">
                not yet verified
              </Badge>
            )}
          </CardTitle>
          <CardDescription className="font-mono text-xs break-all">
            {view.merchant.pubkey}
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        <p className="text-pretty">{view.description}</p>
        <p className="text-3xl font-semibold">{formatPrice(amount)}</p>
        <p className="text-sm text-muted-foreground">
          You pay exactly this amount. The merchant pays the gateway fee of {formatPrice(fee)} out
          of it. The payment sits in a contract that releases it to the merchant after{" "}
          {duration(timing.disputeWindowSec)}, unless you release it earlier or open a dispute.
        </p>
      </CardContent>
    </Card>
  );
}
