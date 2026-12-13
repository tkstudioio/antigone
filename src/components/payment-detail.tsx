"use client";

import { use } from "react";
import Link from "next/link";
import { isAxiosError } from "axios";
import { ArrowLeft, Link2, Scale } from "lucide-react";
import { match } from "ts-pattern";

import { CancelPaymentLinkButton } from "@/components/cancel-payment-link-button";
import { DisputeChatThread } from "@/components/dispute-chat-thread";
import { ClaimNowButton } from "@/components/claim-now-button";
import { CosignReleaseCard } from "@/components/cosign-release-card";
import { PartialRefundDialog } from "@/components/partial-refund-dialog";
import { PaymentFlags, PaymentStatusBadge } from "@/components/payment-status-badge";
import { PaymentVerificationBadge } from "@/components/payment-verification-badge";
import { RefundDialog } from "@/components/refund-dialog";
import { RenewNowButton } from "@/components/renew-now-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { H1 } from "@/components/ui/typography";
import { useMerchantKey } from "@/hooks/accounts";
import {
  useMerchantPayment,
  useMerchantVerification,
  type MerchantPaymentDetail,
  type MerchantVerification,
} from "@/hooks/payments";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { formatPrice } from "@/lib/utils";

const formatDate = (value: string | null) =>
  value ? new Date(value).toLocaleString("en-US") : "—";

/** Statuses in which the payment's own coin is still in a contract (refundable, renewable). */
const COIN_LIVE = ["awaiting_payment", "expired", "paid", "disputed"];

export function PaymentDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const payment = useMerchantPayment(id);
  const verification = useMerchantVerification(payment.data);

  return (
    <div className="space-y-6">
      <Button variant="ghost" action="muted" size="sm" asChild>
        <Link href="/dashboard">
          <ArrowLeft />
          Payments
        </Link>
      </Button>
      {match(payment)
        .with({ isPending: true }, () => <Skeleton className="h-96 w-full" />)
        .with({ isError: true }, ({ error }) => (
          <Alert action="negative">
            <AlertTitle>
              {isAxiosError(error) && error.response?.status === 404
                ? "Payment not found"
                : "Could not load this payment"}
            </AlertTitle>
          </Alert>
        ))
        .with({ isSuccess: true }, ({ data }) => (
          <PaymentView payment={data} verification={verification} />
        ))
        .otherwise(() => null)}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[12rem_1fr]">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm break-words">{children}</dd>
    </div>
  );
}

function PaymentView({
  payment,
  verification,
}: {
  payment: MerchantPaymentDetail;
  verification: MerchantVerification;
}) {
  const verified = verification.status === "verified" ? verification.verified : null;
  const key = useMerchantKey();
  const coin =
    payment.coinOutpoint && COIN_LIVE.includes(payment.status) ? payment.coinOutpoint : null;
  const unix = (seconds: number) => new Date(seconds * 1000).toISOString();
  // The contract's terms come from the verified parameters once verified, never from the row.
  const terms = verified
    ? {
        amount: verified.params.amount,
        fee: verified.params.fee,
        claimAt: unix(verified.params.claimAt),
        arbitrateBy: unix(verified.params.arbitrateBy),
        address: verified.address,
      }
    : {
        amount: payment.amount,
        fee: payment.fee,
        claimAt: payment.claimAt,
        arbitrateBy: payment.arbitrateBy,
        address: payment.contractAddress,
      };

  return (
    <>
      <div className="space-y-2">
        <H1 className="text-3xl">{payment.description}</H1>
        <div className="flex flex-wrap items-center gap-2">
          <PaymentStatusBadge status={payment.status} />
          <span className="font-mono text-xs text-muted-foreground">{payment.id}</span>
        </div>
      </div>

      {payment.status === "created" && (
        <Alert action="muted">
          <Link2 />
          <AlertTitle>Waiting for the customer to open the link</AlertTitle>
          <AlertDescription>
            <p>
              The link can be opened until {new Date(payment.expiresAt).toLocaleString("en-US")}.
            </p>
            <CancelPaymentLinkButton id={payment.id} />
          </AlertDescription>
        </Alert>
      )}

      <PaymentVerificationBadge verification={verification} />
      <PaymentFlags flags={payment.flags} />

      {payment.refundOffer && (payment.status === "paid" || payment.status === "disputed") && (
        <Alert action="muted">
          <Scale />
          <AlertTitle>Partial refund offered</AlertTitle>
          <AlertDescription>
            You signed an offer to refund the buyer{" "}
            {verified
              ? formatPrice(
                  (payment.paidAmount ?? verified.params.amount) -
                    verified.params.fee -
                    payment.refundOffer.merchantShare
                )
              : "part of this payment"}
            , keeping {formatPrice(payment.refundOffer.merchantShare)} for yourself. It takes effect
            when the buyer accepts it from their receipt; if the coin is renewed or released first,
            it lapses. You can replace it with a new offer.
          </AlertDescription>
        </Alert>
      )}

      {payment.status === "refunded" && payment.refundedAmount !== null && (
        <Alert action="muted">
          <Scale />
          <AlertTitle>Refunded</AlertTitle>
          <AlertDescription>
            The buyer received {formatPrice(payment.refundedAmount)} back
            {payment.paidAmount !== null && payment.refundedAmount < payment.paidAmount
              ? " (a partial refund: the rest went to you and the gateway fee)"
              : ""}
            .
          </AlertDescription>
        </Alert>
      )}

      {payment.buyerRelease && payment.status === "paid" && coin && (
        <CosignReleaseCard
          paymentId={payment.id}
          verified={verified}
          outpoint={coin}
          buyerRelease={payment.buyerRelease}
        />
      )}

      {(payment.status === "disputed" || payment.disputeOpened) &&
        (verified ? (
          <DisputeChatThread
            paymentId={payment.id}
            privateKey={key?.privateKey ?? null}
            merchant={verified.params.merchantPk}
            buyer={verified.params.buyerPk}
          />
        ) : (
          <Alert action="muted">
            <AlertTitle>Dispute chat</AlertTitle>
            <AlertDescription>
              The chat opens once this payment&apos;s contract is verified in this browser.
            </AlertDescription>
          </Alert>
        ))}

      <Card>
        <CardHeader>
          <CardTitle>Payment</CardTitle>
          <CardDescription>
            {verified
              ? "Amount, fee, deadlines and addresses are the verified contract's. What was received, the dates it happened and the status are what the gateway's watcher reports."
              : "What the gateway reports: not verified in this browser."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="space-y-3">
            <Row label="Reference">{payment.reference ?? "—"}</Row>
            <Row label="Amount">{formatPrice(terms.amount)}</Row>
            <Row label="Gateway fee">{formatPrice(terms.fee)}</Row>
            <Row label="Received">
              {payment.paidAmount === null ? "—" : formatPrice(payment.paidAmount)}
              {payment.paidAmount !== null && payment.paidAmount < payment.amount && (
                <span className="text-negative"> (short of the amount)</span>
              )}
            </Row>
            <Row label="Created">{formatDate(payment.createdAt)}</Row>
            <Row label="Checkout expires">{formatDate(payment.expiresAt)}</Row>
            <Row label="Paid">{formatDate(payment.paidAt)}</Row>
            <Row label="Dispute window ends">{formatDate(terms.claimAt)}</Row>
            <Row label="Arbitration deadline">{formatDate(terms.arbitrateBy)}</Row>
            <Row label="Settled">{formatDate(payment.settledAt)}</Row>
            <Row label="Contract address">
              <span className="font-mono text-xs">{terms.address ?? "—"}</span>
            </Row>
            <Row label="Buyer refund address">
              <span className="font-mono text-xs">{payment.buyerRefundAddress ?? "—"}</span>
            </Row>
          </dl>
        </CardContent>
      </Card>

      {(coin || payment.extraCoins.length > 0) && (
        <Card>
          <CardHeader>
            <CardTitle>Coins</CardTitle>
            <CardDescription>
              As the gateway last saw them. Each action reads the coin from the Arkade operator
              first and fails if it is already spent. Renewal runs on its own every 15 minutes;
              &ldquo;Renew now&rdquo; does the same without any key.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {coin && (
              <CoinRow
                title="Payment coin"
                outpoint={coin}
                value={payment.paidAmount}
                detail={`Batch expiry ${formatDate(payment.vtxoExpiresAt)}`}
                payment={payment}
                verified={verified}
                partialRefund={
                  payment.partialRefundSupported &&
                  (payment.status === "paid" || payment.status === "disputed")
                }
              />
            )}
            {payment.extraCoins.map((extra) => (
              <CoinRow
                key={extra.outpoint}
                title="Extra coin (last seen)"
                outpoint={extra.outpoint}
                value={extra.value}
                detail="Refund it before the dispute window ends, or it is claimed for you after it."
                payment={payment}
                verified={verified}
              />
            ))}
          </CardContent>
        </Card>
      )}

      {payment.txids.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Transactions</CardTitle>
            <CardDescription>
              The funding coin, then each spend of the payment&apos;s coin.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="space-y-1">
              {payment.txids.map((txid) => (
                <li key={txid} className="font-mono text-xs break-all">
                  {txid}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </>
  );
}

function CoinRow({
  title,
  outpoint,
  value,
  detail,
  payment,
  verified,
  partialRefund = false,
}: {
  title: string;
  outpoint: string;
  value: number | null;
  detail: string;
  payment: MerchantPaymentDetail;
  verified: VerifiedPayment | null;
  /** Offer the "Partial refund" action (the payment's own coin, paid or disputed). */
  partialRefund?: boolean;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-semibold">
          {title}
          {value !== null && ` · ${formatPrice(value)}`}
        </p>
        <p className="font-mono text-xs break-all text-muted-foreground">{outpoint}</p>
        <p className="text-xs text-muted-foreground">{detail}</p>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        {partialRefund && (
          <PartialRefundDialog
            paymentId={payment.id}
            verified={verified}
            outpoint={outpoint}
            lastSeenValue={value}
            disputed={payment.status === "disputed"}
          />
        )}
        {payment.status !== "disputed" && (
          <ClaimNowButton
            paymentId={payment.id}
            verified={verified}
            outpoint={outpoint}
            hideBeforeClaimAt
          />
        )}
        <RenewNowButton paymentId={payment.id} verified={verified} outpoint={outpoint} />
        <RefundDialog
          paymentId={payment.id}
          verified={verified}
          outpoint={outpoint}
          lastSeenValue={value}
          refundAddress={payment.buyerRefundAddress}
        />
      </div>
    </div>
  );
}
