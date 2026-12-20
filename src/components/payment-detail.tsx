"use client";

import { use } from "react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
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
import { Scale } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { match } from "ts-pattern";

import { DisputeChatThread } from "@/components/dispute-chat-thread";
import { CopyButton } from "@/components/common/copy-button";
import { DetailList, DetailRow } from "@/components/common/detail-row";
import { PaymentItemsList } from "@/components/payment-items-list";
import { refundBreakdown } from "@/lib/payment-items";
import { formatDateTime } from "@/components/common/format";
import { PageHeader } from "@/components/page-header";
import { PaymentHero } from "@/components/payment-hero";
import {
  FLAG_TEXT,
  PaymentFlags,
  PaymentStatusBadge,
  actionableFlags,
} from "@/components/payment-status-badge";
import { PaymentTechnicalDetails } from "@/components/payment-technical-details";
import {
  PaymentVerificationBadge,
  PaymentVerificationPill,
  verificationBlockReason,
} from "@/components/payment-verification-badge";
import { RefundDialog } from "@/components/refund-dialog";
import { useMerchantKey } from "@/hooks/accounts";
import {
  useMerchantPayment,
  useMerchantVerification,
  wasCancelled,
  type MerchantPaymentDetail,
  type MerchantVerification,
} from "@/hooks/payments";
import { formatPrice } from "@/lib/utils";

/** Statuses in which the payment's own funds are still in a contract (refundable, renewable). */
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
        <div className="flex flex-col gap-6" aria-hidden>
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-56 w-full" />
        </div>
      </>
    ))
    .with({ isError: true }, ({ error, refetch, isRefetching }) => {
      const notFound = isAxiosError(error) && error.response?.status === 404;
      return (
        <>
          <PageHeader title="Payment" back={BACK} />
          <Alert action="negative">
            <AlertTitle>
              {notFound ? "Payment not found" : "Could not load this payment"}
            </AlertTitle>
            <AlertDescription className="flex flex-wrap items-center gap-3">
              {notFound
                ? "It does not exist, or it belongs to another merchant."
                : "Check your connection and try again."}
              {!notFound && (
                <Button
                  variant="outline"
                  action="muted"
                  size="sm"
                  loading={isRefetching}
                  onClick={() => void refetch()}
                >
                  Try again
                </Button>
              )}
            </AlertDescription>
          </Alert>
        </>
      );
    })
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
  const cancelled = wasCancelled(payment);
  const urgent = actionableFlags(payment.flags);
  const quietFlags = payment.flags.filter((flag) => !FLAG_TEXT[flag].actionable);
  const partialRefund =
    payment.partialRefundSupported && (payment.status === "paid" || payment.status === "disputed");
  const showReceipt = payment.status !== "created" && payment.status !== "expired";
  const paidOutOrRefunded = payment.status === "released" || payment.status === "refunded";
  // A breakdown is shown only when it adds up to the sats it claims to explain: what the buyer
  // received (settled), or the buyer's leg of the pending offer.
  const refundedItems =
    payment.status === "refunded"
      ? refundBreakdown(payment.items, payment.refundedItems, payment.refundedAmount)
      : null;
  const offerOpen =
    payment.refundOffer !== null && (payment.status === "paid" || payment.status === "disputed");
  const offeredItems =
    offerOpen && payment.refundOffer && payment.paidAmount !== null
      ? refundBreakdown(
          payment.items,
          payment.refundOffer.items,
          payment.paidAmount - terms.fee - payment.refundOffer.merchantShare
        )
      : null;

  return (
    <>
      <PageHeader
        back={BACK}
        title={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="min-w-0 break-words">{payment.description || payment.id}</span>
            <span className="flex flex-wrap items-center gap-2">
              <PaymentStatusBadge
                status={payment.status}
                audience="merchant"
                paidAmount={payment.paidAmount}
                refundedAmount={payment.refundedAmount}
                cancelled={cancelled}
              />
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

      <div className="flex max-w-3xl min-w-0 flex-col gap-6">
        <PaymentHero
          payment={payment}
          verified={verified}
          terms={terms}
          coin={coin}
          checkoutUrl={checkoutUrl}
        />

        <PaymentVerificationBadge verification={verification} />
        <PaymentFlags flags={urgent} only="actionable" />

        {payment.refundOffer && (payment.status === "paid" || payment.status === "disputed") && (
          <Alert action="muted" icon={<Scale />}>
            <AlertTitle>Refund offer sent</AlertTitle>
            <AlertDescription>
              {verified
                ? `You offered ${formatPrice(
                    (payment.paidAmount ?? verified.params.amount) -
                      verified.params.fee -
                      payment.refundOffer.merchantShare
                  )} back, keeping ${formatPrice(payment.refundOffer.merchantShare)}.`
                : "You offered the customer part of this payment back."}{" "}
              It takes effect when they accept it from their receipt; if the payment moves on first
              it lapses. You can replace it with a new offer.
            </AlertDescription>
          </Alert>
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
              <AlertTitle>Messages with the customer</AlertTitle>
              <AlertDescription>
                The conversation opens once this payment has been checked in this browser.
              </AlertDescription>
            </Alert>
          ))}

        {payment.items.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle>Items</CardTitle>
              {offeredItems && (
                <CardDescription>
                  The lines marked are in the refund you offered; nothing moved yet.
                </CardDescription>
              )}
            </CardHeader>
            <CardContent>
              <PaymentItemsList
                items={payment.items}
                refunds={refundedItems ?? offeredItems}
                refundLabel={refundedItems ? "refunded" : "offered back"}
              />
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle>Details</CardTitle>
          </CardHeader>
          <CardContent>
            <DetailList>
              <DetailRow label="Amount">
                <span className="tabular-nums">{formatPrice(terms.amount)}</span>
              </DetailRow>
              <DetailRow label="Service fee">
                <span className="tabular-nums">{formatPrice(terms.fee)}</span>
              </DetailRow>
              {payment.status !== "refunded" && payment.status !== "expired" && (
                <DetailRow label="You receive">
                  <span className="font-sans-semibold tabular-nums">
                    {formatPrice(terms.amount - terms.fee)}
                  </span>
                </DetailRow>
              )}
              {payment.paidAmount !== null && payment.paidAmount !== terms.amount && (
                <DetailRow label="Customer paid">
                  <span className="tabular-nums">{formatPrice(payment.paidAmount)}</span>
                </DetailRow>
              )}
              {payment.refundedAmount !== null && (
                <DetailRow label="Refunded">
                  <span className="tabular-nums">{formatPrice(payment.refundedAmount)}</span>
                </DetailRow>
              )}
              <DetailRow label="Created">{formatDateTime(payment.createdAt)}</DetailRow>
              {payment.status === "created" && (
                <DetailRow label="Link valid until">{formatDateTime(payment.expiresAt)}</DetailRow>
              )}
              {payment.paidAt && (
                <DetailRow label="Paid">{formatDateTime(payment.paidAt)}</DetailRow>
              )}
              {payment.settledAt && paidOutOrRefunded && (
                <DetailRow label={payment.status === "refunded" ? "Refunded on" : "Paid out"}>
                  {formatDateTime(payment.settledAt)}
                </DetailRow>
              )}
            </DetailList>
          </CardContent>
        </Card>

        {coin && (
          <Card>
            <CardHeader>
              <CardTitle>Refund the customer</CardTitle>
              <CardDescription>
                {payment.status === "paid" || payment.status === "disputed"
                  ? "Send the money back: all of it, or part of it if you agree an amount with the customer."
                  : "Send what the customer paid back to them."}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {blockReason && (
                <p className="text-sm text-muted-foreground">Refunds are paused: {blockReason}.</p>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <RefundDialog
                  paymentId={payment.id}
                  verified={verified}
                  outpoint={coin}
                  lastSeenValue={payment.paidAmount}
                  refundAddress={payment.buyerRefundAddress}
                  allowPartial={partialRefund}
                  disputed={payment.status === "disputed"}
                  items={payment.items}
                />
              </div>
              {payment.extraCoins.map((extra) => (
                <div
                  key={extra.outpoint}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3"
                >
                  <div className="flex flex-col">
                    <span className="text-sm font-sans-medium text-foreground">
                      Extra payment · {formatPrice(extra.value)}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      Refund it before the review period ends, or it pays out to you.
                    </span>
                  </div>
                  <RefundDialog
                    paymentId={payment.id}
                    verified={verified}
                    outpoint={extra.outpoint}
                    lastSeenValue={extra.value}
                    refundAddress={payment.buyerRefundAddress}
                    label="Refund"
                  />
                </div>
              ))}
            </CardContent>
          </Card>
        )}

        {showReceipt && (
          <Card>
            <CardHeader>
              <CardTitle>Customer&apos;s receipt</CardTitle>
              <CardDescription>
                This is the customer&apos;s page: hand them the link or let them scan it. Opening it
                from your own browser would make you the payer.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4 sm:flex-row sm:items-center">
              <div className="w-fit shrink-0 rounded-md bg-white p-2.5">
                <QRCodeSVG
                  value={checkoutUrl}
                  size={112}
                  marginSize={0}
                  title="QR code of the customer's receipt"
                />
              </div>
              <InputGroup className="sm:flex-1">
                <InputGroupInput
                  readOnly
                  mono
                  aria-label="Customer's receipt link"
                  value={checkoutUrl}
                />
                <InputGroupAddon>
                  <CopyButton
                    value={checkoutUrl}
                    label="Copy the customer's receipt link"
                    successText="Link copied"
                  />
                </InputGroupAddon>
              </InputGroup>
            </CardContent>
          </Card>
        )}

        <PaymentTechnicalDetails
          payment={payment}
          verified={verified}
          terms={terms}
          coin={coin}
          hiddenFlags={quietFlags}
          defaultOpen={payment.flags.includes("renew_overdue")}
        />
      </div>
    </>
  );
}
