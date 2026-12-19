"use client";

import { use } from "react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Amount,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Skeleton,
} from "@tkstudio/design-system";
import { isAxiosError } from "axios";
import { Link2, Scale } from "lucide-react";
import { match } from "ts-pattern";

import { CancelPaymentLinkButton } from "@/components/cancel-payment-link-button";
import { ClaimNowButton } from "@/components/claim-now-button";
import { CosignReleaseCard } from "@/components/cosign-release-card";
import { DisputeChatThread } from "@/components/dispute-chat-thread";
import { CopyButton } from "@/components/common/copy-button";
import { DetailList, DetailRow } from "@/components/common/detail-row";
import { formatDateTime } from "@/components/common/format";
import { PageHeader } from "@/components/page-header";
import { PartialRefundDialog } from "@/components/partial-refund-dialog";
import { PaymentFlags, PaymentStatusBadge } from "@/components/payment-status-badge";
import {
  PaymentVerificationBadge,
  PaymentVerificationPill,
  verificationBlockReason,
} from "@/components/payment-verification-badge";
import { RefundDialog } from "@/components/refund-dialog";
import { RenewNowButton } from "@/components/renew-now-button";
import { useMerchantKey } from "@/hooks/accounts";
import {
  useMerchantPayment,
  useMerchantVerification,
  type MerchantPaymentDetail,
  type MerchantVerification,
} from "@/hooks/payments";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { formatPrice } from "@/lib/utils";

/** Statuses in which the payment's own coin is still in a contract (refundable, renewable). */
const COIN_LIVE = ["awaiting_payment", "expired", "paid", "disputed"];

const BACK = { href: "/dashboard", label: "Payments" };

export function PaymentDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const payment = useMerchantPayment(id);
  const verification = useMerchantVerification(payment.data);

  return match(payment)
    .with({ isPending: true }, () => (
      <>
        <PageHeader title="Payment" back={BACK} />
        <div className="grid gap-6 lg:grid-cols-3">
          <Skeleton className="h-96 w-full lg:col-span-2" />
          <Skeleton className="h-72 w-full" />
        </div>
      </>
    ))
    .with({ isError: true }, ({ error }) => (
      <>
        <PageHeader title="Payment" back={BACK} />
        <Alert action="negative">
          <AlertTitle>
            {isAxiosError(error) && error.response?.status === 404
              ? "Payment not found"
              : "Could not load this payment"}
          </AlertTitle>
          <AlertDescription>
            {isAxiosError(error) && error.response?.status === 404
              ? "It does not exist, or it belongs to another merchant."
              : "Check your connection and reload the page."}
          </AlertDescription>
        </Alert>
      </>
    ))
    .with({ isSuccess: true }, ({ data }) => (
      <PaymentView payment={data} verification={verification} />
    ))
    .otherwise(() => null);
}

function PaymentView({
  payment,
  verification,
}: {
  payment: MerchantPaymentDetail;
  verification: MerchantVerification;
}) {
  const verified = verification.status === "verified" ? verification.verified : null;
  const blockReason = verificationBlockReason(verification);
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
  const checkoutUrl = `${typeof window === "undefined" ? "" : window.location.origin}/pay/${payment.id}`;

  return (
    <>
      <PageHeader
        back={BACK}
        title={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="min-w-0 break-words">{payment.description || payment.id}</span>
            <span className="flex flex-wrap items-center gap-2">
              <PaymentStatusBadge status={payment.status} />
              <PaymentVerificationPill verification={verification} />
            </span>
          </span>
        }
        description={
          <>
            {payment.reference ? `${payment.reference} · ` : ""}
            <span className="font-mono text-xs">{payment.id}</span>
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-3 lg:items-start">
        <div className="flex min-w-0 flex-col gap-6 lg:col-span-2">
          {payment.status === "created" && (
            <Alert action="muted" icon={<Link2 />}>
              <AlertTitle>Waiting for the customer to open the link</AlertTitle>
              <AlertDescription>
                The link can be opened until {formatDateTime(payment.expiresAt)}.
              </AlertDescription>
            </Alert>
          )}

          <PaymentVerificationBadge verification={verification} />
          <PaymentFlags flags={payment.flags} />

          {payment.refundOffer && (payment.status === "paid" || payment.status === "disputed") && (
            <Alert action="muted" icon={<Scale />}>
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
                , keeping {formatPrice(payment.refundOffer.merchantShare)} for yourself. It takes
                effect when the buyer accepts it from their receipt; if the coin is renewed or
                released first, it lapses. You can replace it with a new offer.
              </AlertDescription>
            </Alert>
          )}

          {payment.status === "refunded" && payment.refundedAmount !== null && (
            <Alert action="muted" icon={<Scale />}>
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
              <CardContent className="flex flex-col gap-4">
                {blockReason && (
                  <Alert action="warning">
                    <AlertDescription>
                      Refund, partial refund, claim and renew are disabled: {blockReason}.
                    </AlertDescription>
                  </Alert>
                )}
                {coin && (
                  <CoinRow
                    title="Payment coin"
                    outpoint={coin}
                    value={payment.paidAmount}
                    detail={`Batch expiry ${formatDateTime(payment.vtxoExpiresAt)}`}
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
              <CardTitle>Contract</CardTitle>
              <CardDescription>
                {verified
                  ? "Deadlines and addresses are the verified contract's."
                  : "What the gateway reports: not verified in this browser."}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <DetailList>
                <DetailRow label="Dispute window ends">{formatDateTime(terms.claimAt)}</DetailRow>
                <DetailRow label="Arbitration deadline">
                  {formatDateTime(terms.arbitrateBy)}
                </DetailRow>
                <DetailRow label="Contract address" mono>
                  {terms.address ?? "—"}
                </DetailRow>
                <DetailRow label="Buyer refund address" mono>
                  {payment.buyerRefundAddress ?? "—"}
                </DetailRow>
              </DetailList>
            </CardContent>
          </Card>

          {payment.txids.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Transactions</CardTitle>
                <CardDescription>
                  The funding coin, then each spend of the payment&apos;s coin.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ul className="flex flex-col gap-2">
                  {payment.txids.map((txid) => (
                    <li key={txid} className="flex items-center gap-1">
                      <span className="min-w-0 flex-1 truncate font-mono text-xs" title={txid}>
                        {txid}
                      </span>
                      <CopyButton value={txid} label="Copy transaction id" />
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </div>

        <aside className="order-first flex min-w-0 flex-col gap-6 lg:order-last">
          <Card>
            <CardHeader>
              <CardDescription>
                {verified ? "Amount (verified contract)" : "Amount (not verified)"}
              </CardDescription>
              <Amount>{formatPrice(terms.amount)}</Amount>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <DetailList>
                <DetailRow label="Gateway fee">
                  <span className="tabular-nums">{formatPrice(terms.fee)}</span>
                </DetailRow>
                <DetailRow label="Received">
                  <span className="tabular-nums">
                    {payment.paidAmount === null ? "—" : formatPrice(payment.paidAmount)}
                  </span>
                  {payment.paidAmount !== null && payment.paidAmount < payment.amount && (
                    <span className="text-negative-text"> (short of the amount)</span>
                  )}
                </DetailRow>
                {payment.refundedAmount !== null && (
                  <DetailRow label="Refunded">
                    <span className="tabular-nums">{formatPrice(payment.refundedAmount)}</span>
                  </DetailRow>
                )}
                <DetailRow label="Created">{formatDateTime(payment.createdAt)}</DetailRow>
                <DetailRow label="Checkout expires">{formatDateTime(payment.expiresAt)}</DetailRow>
                <DetailRow label="Paid">{formatDateTime(payment.paidAt)}</DetailRow>
                <DetailRow label="Settled">{formatDateTime(payment.settledAt)}</DetailRow>
              </DetailList>
              <p className="text-xs text-muted-foreground">
                What was received, the dates it happened and the status are what the gateway&apos;s
                watcher reports.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Checkout link</CardTitle>
              <CardDescription>
                {payment.status === "created"
                  ? "Send it to the customer. Do not open it on this device: it would make this browser the payer."
                  : "The customer's payment page."}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <InputGroup>
                <InputGroupInput readOnly mono aria-label="Checkout link" value={checkoutUrl} />
                <InputGroupAddon>
                  <CopyButton
                    value={checkoutUrl}
                    label="Copy checkout link"
                    successText="Link copied"
                  />
                </InputGroupAddon>
              </InputGroup>
              {payment.status === "created" && (
                <div>
                  <CancelPaymentLinkButton id={payment.id} />
                </div>
              )}
            </CardContent>
          </Card>
        </aside>
      </div>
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
    <div className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="flex flex-wrap items-baseline justify-between gap-2 text-sm font-sans-semibold text-foreground">
          {title}
          {value !== null && <span className="tabular-nums">{formatPrice(value)}</span>}
        </p>
        <div className="flex items-center gap-1">
          <span
            className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
            title={outpoint}
          >
            {outpoint}
          </span>
          <CopyButton value={outpoint} label="Copy coin outpoint" />
        </div>
        <p className="text-xs text-muted-foreground">{detail}</p>
      </div>
      <div className="flex flex-wrap gap-2">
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
