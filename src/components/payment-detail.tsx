"use client";

import { use, useState } from "react";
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
  Skeleton,
} from "@tkstudio/design-system";
import { isAxiosError } from "axios";
import { Scale, SearchX } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { match } from "ts-pattern";

import { DisputeChatThread } from "@/components/dispute-chat-thread";
import { CopyButton } from "@/components/common/copy-button";
import { DetailList, DetailRow } from "@/components/common/detail-row";
import { PaymentItemsList } from "@/components/payment-items-list";
import { refundBreakdown } from "@/lib/payment-items";
import { PageHeader } from "@/components/page-header";
import { PaymentHero } from "@/components/payment-hero";
import { PaymentFlags } from "@/components/payment-status-badge";
import { formatDateTime } from "@/components/common/format";
import { actionableFlags } from "@/lib/payment-flag-text";
import { PaymentTechnicalDetails } from "@/components/payment-technical-details";
import { PaymentTimeline } from "@/components/payment-timeline";
import {
  PaymentVerificationBadge,
  PaymentVerificationPill,
} from "@/components/payment-verification-badge";
import { RefundDialog } from "@/components/refund-dialog";
import { useMerchantKey } from "@/hooks/accounts";
import {
  useMerchantPayment,
  useMerchantVerification,
  usePaymentCoin,
  type MerchantPaymentDetail,
  type MerchantVerification,
} from "@/hooks/payments";
import { extraPayments, type ExtraPayment, type ExtraState } from "@/lib/merchant/extra-payments";
import { latePaymentWorth } from "@/lib/merchant/late-worth";
import { anchorVerification } from "@/lib/merchant/verification";
import { priceFirst, valueText } from "@/lib/amount-unit";
import { ExchangeRateWarning } from "@/components/checkout-stage-notices";
import type { RateCheck } from "@/lib/rate/check";
import { formatMoney } from "@/lib/rate/money";
import { cn, formatPrice, formatSats } from "@/lib/utils";

/** A figure of the summary: the exact sats, with what qualifies them under them. */
function Figure({ main, under }: { main: React.ReactNode; under: string | null }) {
  return (
    <span className="flex flex-col items-end tabular-nums">
      <span>{main}</span>
      {under && <span className="text-xs text-muted-foreground">{under}</span>}
    </span>
  );
}

/** Statuses in which the payment's own funds are still in a contract (refundable, renewable). */
const COIN_LIVE = ["awaiting_payment", "expired", "paid", "disputed"];

/**
 * A narrow aside on the left and the main column from `lg`; below it one column: main, aside, then the
 * technical details.
 */
const LAYOUT =
  "grid min-w-0 gap-6 lg:grid-cols-[20rem_minmax(0,1fr)] lg:grid-rows-[auto_1fr] lg:items-start";
const MAIN = "min-w-0 lg:col-start-2";
const ASIDE = "min-w-0 lg:col-start-1 lg:row-span-2 lg:row-start-1";

const EXTRA_TEXT: Record<ExtraState, string> = {
  refundable: "Refund it before the review period ends, or it pays out to you.",
  review: "The customer reported a problem with it, so it is on hold. You can refund it.",
  stuck:
    "It cannot be refunded from here: contact support. Don't refund this payment in its place.",
  unchecked: "Not checked on the network yet.",
};

const BACK = { href: "/dashboard", label: "Payments" };

export function PaymentDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const payment = useMerchantPayment(id);
  const checked = useMerchantVerification(payment.data);
  // Once the network has told when its money arrived, the contract's dates are held against that.
  const network = usePaymentCoin(
    checked.status === "verified" ? checked.verified : null,
    payment.data?.coinOutpoint ?? null
  );
  const verification = anchorVerification(checked, network.data?.firstSeenMs ?? null);

  return match(payment)
    .with({ isPending: true }, () => (
      <>
        <PageHeader title="Payment" back={BACK} />
        <div className={LAYOUT} aria-hidden>
          <div className={cn(MAIN, "flex flex-col gap-6")}>
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-44 w-full" />
          </div>
          <Skeleton className={cn(ASIDE, "h-64 w-full")} />
        </div>
      </>
    ))
    .with({ isError: true }, ({ error, refetch, isRefetching }) => {
      const status = isAxiosError(error) ? error.response?.status : undefined;
      const notFound = status === 404;
      // The gateway refuses the record: somebody changed it in its database.
      const altered = status === 409;
      return (
        <>
          <PageHeader title="Payment" back={BACK} />
          <Alert action="negative">
            <AlertTitle>
              {notFound
                ? "Payment not found"
                : altered
                  ? "This payment's record was changed"
                  : "Could not load this payment"}
            </AlertTitle>
            <AlertDescription className="flex flex-wrap items-center gap-3">
              {notFound
                ? "It does not exist, or it belongs to another merchant."
                : altered
                  ? "It is not the one you created, so it is not shown. Don't hand over the goods for it, and tell whoever runs the gateway."
                  : "Check your connection and try again."}
              {!notFound && !altered && (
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
      <PaymentView
        payment={data}
        verification={verification}
        // Of the same verified contract: none once its age fails it.
        rateCheck={verification.status === "verified" ? checked.rateCheck : null}
        network={network}
      />
    ))
    .otherwise(() => null);
}

function PaymentView({
  payment,
  verification,
  rateCheck,
  network,
}: {
  payment: MerchantPaymentDetail;
  verification: MerchantVerification;
  /** Null until the contract is verified. */
  rateCheck: RateCheck | null;
  network: ReturnType<typeof usePaymentCoin>;
}) {
  const verified = verification.status === "verified" ? verification.verified : null;
  const key = useMerchantKey();
  const live = COIN_LIVE.includes(payment.status);
  const [refunding, setRefunding] = useState(false);
  const [refundingExtra, setRefundingExtra] = useState<ExtraPayment | null>(null);
  // The payment's funds as the network shows them at the verified contract. The gateway's own
  // outpoint is used only until that read answers, and its value never for a refund.
  const found = network.data?.coin ?? null;
  const coin = live ? (network.data ? network.data.outpoint : payment.coinOutpoint) : null;
  const disputedNow = found ? found.at === "disputed" : payment.status === "disputed";
  // The payment's own coin put on-chain; null until the network was read. No action is offered on it:
  // `coin` is then null, or another transfer that can still be moved.
  const stranded = live && network.data ? network.data.stranded : null;
  const { extras, rows: extraRows } = extraPayments(
    payment.extraCoins,
    network.data?.extras,
    refundingExtra
  );
  const fundsMissing =
    network.isSuccess &&
    !found &&
    !stranded &&
    (payment.status === "paid" || payment.status === "disputed");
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
  const { checkoutUrl } = payment;
  // A rate that fails the check leaves sats only; it pauses no action.
  const badRate = rateCheck?.status === "bad";
  const price = badRate ? null : payment.price;
  const rated = rateCheck?.status === "ok" ? rateCheck : null;
  // Only the very coin the watcher follows proves that a flag speaks of another one.
  const ownCoinLive = found !== null && network.data?.outpoint === payment.coinOutpoint;
  // What a late payment was worth, only for a payment whose contract and rate passed here.
  const late =
    rated && payment.flags.includes("late")
      ? latePaymentWorth({
          lateRate: payment.lateRate,
          price: rated.price,
          sats: ownCoinLive ? found.coin.value : payment.paidAmount,
          arrivedMs: network.data?.firstSeenMs ?? null,
        })
      : null;
  const flagged = {
    ...payment,
    extraCoins: extras,
    ownCoinLive,
    lateWorth: late && {
      value: formatMoney(late.price),
      at: formatDateTime(new Date(late.atMs).toISOString()),
    },
  };
  const total = priceFirst(price, terms.amount);
  // The lines of a priced payment are cents, whatever the rate: they are the order.
  const priced = payment.price
    ? { price: payment.price, amount: terms.amount, unit: "currency" as const }
    : null;
  const urgent = actionableFlags(flagged);
  const quietFlags = payment.flags.filter((flag) => !urgent.includes(flag));
  const partialRefund =
    payment.partialRefundSupported && (payment.status === "paid" || payment.status === "disputed");
  const showReceipt = payment.status !== "created" && payment.status !== "expired";
  // The net is certain only while the full payment heads to the merchant, or once it got there: a
  // review, a refund or a short payment changes it.
  const short =
    payment.paidAmount !== null && terms.amount !== null && payment.paidAmount < terms.amount;
  // A full refund carries no service fee.
  const refundedInFull =
    payment.status === "refunded" &&
    payment.refundedAmount !== null &&
    payment.refundedAmount === payment.paidAmount;
  // Null where a payment priced in a currency has no sats yet.
  const net = terms.amount === null || terms.fee === null ? null : terms.amount - terms.fee;
  const showNet =
    !short && ["created", "awaiting_payment", "paid", "released"].includes(payment.status);
  // A breakdown is shown only when it adds up to the sats it claims to explain: what the buyer
  // received (settled), or the buyer's leg of the pending offer. On a priced payment its entries are
  // cents, so it takes a verified rate to add them up.
  const whole = rated ?? undefined;
  const refundedItems =
    payment.status === "refunded"
      ? refundBreakdown(payment.items, payment.refundedItems, payment.refundedAmount, whole)
      : null;
  const offerOpen =
    payment.refundOffer !== null && (payment.status === "paid" || payment.status === "disputed");
  const offeredItems =
    offerOpen && payment.refundOffer && payment.paidAmount !== null && terms.fee !== null
      ? refundBreakdown(
          payment.items,
          payment.refundOffer.items,
          payment.paidAmount - terms.fee - payment.refundOffer.merchantShare,
          whole
        )
      : null;

  return (
    <>
      <PageHeader
        back={BACK}
        title={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="min-w-0 break-words">{payment.description || "Payment"}</span>
            <PaymentVerificationPill verification={verification} />
          </span>
        }
        description={
          <span className="flex min-w-0 flex-wrap items-center gap-x-2">
            {payment.reference && <span className="break-all">{payment.reference} ·</span>}
            <span className="font-mono text-xs break-all">{payment.id}</span>
            <CopyButton
              value={payment.id}
              label="Copy payment id"
              successText="Payment id copied"
            />
          </span>
        }
        actions={
          (coin || refunding) && (
            <RefundDialog
              paymentId={payment.id}
              verified={verified}
              outpoint={coin ?? ""}
              lastSeenValue={found?.coin.value ?? null}
              refundAddress={payment.buyerRefundAddress}
              allowPartial={partialRefund}
              disputed={disputedNow}
              // Without a good rate the lines of a priced payment (cents) cannot be refunded one
              // by one: the refund is then a plain amount in sats.
              items={payment.price && !rated ? [] : payment.items}
              rated={rated}
              onOpenChange={setRefunding}
            />
          )
        }
      />

      <div className={LAYOUT}>
        <div className={cn(MAIN, "flex flex-col gap-6")}>
          <PaymentHero
            payment={payment}
            verified={verified}
            terms={terms}
            price={price}
            rated={rated}
            coin={coin}
            stranded={stranded}
            checkoutUrl={checkoutUrl}
          />

          <PaymentVerificationBadge verification={verification} />
          {badRate && <ExchangeRateWarning />}
          {fundsMissing && (
            <Alert action="warning" icon={<SearchX />}>
              <AlertTitle>We can&apos;t find this payment&apos;s funds on the network</AlertTitle>
              <AlertDescription>
                The gateway reports it as paid, but the network shows no such funds at its contract
                right now. If it was just paid out or refunded this page catches up by itself;
                otherwise don&apos;t ship yet.
              </AlertDescription>
            </Alert>
          )}
          <PaymentFlags payment={flagged} only="actionable" />

          {extraRows.map((extra) => (
            <div
              key={extra.outpoint}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4"
            >
              <div className="flex min-w-0 flex-col">
                <span className="text-sm font-sans-medium text-foreground">
                  Extra payment · {formatPrice(network.data?.values[extra.outpoint] ?? extra.value)}
                </span>
                <span className="text-xs text-muted-foreground">{EXTRA_TEXT[extra.state]}</span>
              </div>
              <RefundDialog
                paymentId={payment.id}
                verified={verified}
                outpoint={extra.outpoint}
                lastSeenValue={
                  extra.state === "refundable" || extra.state === "review"
                    ? (network.data?.values[extra.outpoint] ?? null)
                    : null
                }
                refundAddress={payment.buyerRefundAddress}
                label="Refund extra"
                extra
                onOpenChange={(open) => setRefundingExtra(open ? extra : null)}
              />
            </div>
          ))}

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
                It takes effect when they accept it from their receipt; if the payment moves on
                first it lapses. You can replace it with a new offer.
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
                arbiter={verified.params.arbiterPk}
              />
            ) : (
              <Alert action="muted">
                <AlertTitle>Messages with the customer</AlertTitle>
                <AlertDescription>
                  The conversation opens once this payment has been checked in this browser.
                </AlertDescription>
              </Alert>
            ))}

          <Card>
            <CardHeader>
              <CardTitle>Summary</CardTitle>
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
                priced={priced}
                className="mb-2.5 border-b border-border pb-2"
              />
              <DetailList>
                <DetailRow label={payment.items.length > 0 ? "Total" : "Amount"}>
                  <Figure main={total.main} under={total.under} />
                </DetailRow>
                {payment.paidAmount !== null && payment.paidAmount !== terms.amount && (
                  <DetailRow label="Customer paid">
                    <Figure
                      main={formatPrice(payment.paidAmount)}
                      under={valueText(payment.paidAmount, rated)}
                    />
                  </DetailRow>
                )}
                {!refundedInFull && (
                  <DetailRow label="Service fee">
                    <Figure main={formatSats(terms.fee)} under={valueText(terms.fee, rated)} />
                  </DetailRow>
                )}
                {payment.refundedAmount !== null && (
                  <DetailRow label="Refunded">
                    <Figure
                      main={formatPrice(payment.refundedAmount)}
                      under={valueText(payment.refundedAmount, rated)}
                    />
                  </DetailRow>
                )}
                {showNet && (
                  <DetailRow label={payment.status === "released" ? "You received" : "You receive"}>
                    <span className="font-sans-semibold">
                      <Figure main={formatSats(net)} under={valueText(net, rated)} />
                    </span>
                  </DetailRow>
                )}
              </DetailList>
            </CardContent>
          </Card>
        </div>

        <aside className={ASIDE}>
          <Card>
            {showReceipt && (
              <>
                <CardHeader>
                  <CardTitle>Customer&apos;s receipt</CardTitle>
                  <CardDescription>
                    Let the customer scan it or send them the link. Don&apos;t open it yourself: it
                    is their page.
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col items-center gap-3">
                  {/* Black on white with a quiet zone, so it scans in both themes. */}
                  <div className="rounded-md bg-white p-3">
                    <QRCodeSVG
                      value={checkoutUrl}
                      size={160}
                      marginSize={0}
                      title="QR code of the customer's receipt"
                    />
                  </div>
                  <CopyButton
                    value={checkoutUrl}
                    label="Copy the customer's receipt link"
                    text="Copy link"
                    showLabel
                  />
                </CardContent>
              </>
            )}
            <CardHeader className={cn(showReceipt && "border-t border-border pt-6")}>
              <CardTitle>Progress</CardTitle>
            </CardHeader>
            <CardContent>
              <PaymentTimeline payment={payment} terms={terms} />
            </CardContent>
          </Card>
        </aside>

        <div className={MAIN}>
          <PaymentTechnicalDetails
            payment={flagged}
            verified={verified}
            terms={terms}
            coin={coin}
            rated={rated}
            hiddenFlags={quietFlags}
            defaultOpen={payment.flags.includes("renew_overdue")}
          />
        </div>
      </div>
    </>
  );
}
