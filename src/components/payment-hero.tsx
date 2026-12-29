"use client";

import Link from "next/link";
import {
  Button,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Spinner,
} from "@tkstudio/design-system";
import {
  CircleCheck,
  Hourglass,
  Link2,
  Link2Off,
  Scale,
  ShieldCheck,
  Undo2,
  Unlink,
  Wallet,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";

import { CancelPaymentLinkButton } from "@/components/cancel-payment-link-button";
import { CopyButton } from "@/components/common/copy-button";
import { formatDateTime } from "@/components/common/format";
import { StatusHero } from "@/components/common/status-hero";
import { CosignReleaseCard } from "@/components/cosign-release-card";
import { wasCancelled, type MerchantPaymentDetail } from "@/hooks/payments";
import { priceFirst, valueText, type RatedAmount } from "@/lib/amount-unit";
import type { VerifiedPayment } from "@/lib/contract/verify";
import type { Price } from "@/lib/rate/money";
import { formatPrice, formatSats } from "@/lib/utils";

const day = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { dateStyle: "medium" }) : null;

/**
 * The answer to "did I get paid, how much do I receive, when does it arrive, what do I do now":
 * one block per payment state, with the one thing to do in its actions slot. `terms` carries the
 * VERIFIED contract's amount and fee once verified (never the row's), so the net is the contract's.
 */
export function PaymentHero({
  payment,
  verified,
  terms,
  price,
  rated,
  coin,
  stranded,
  checkoutUrl,
}: {
  payment: MerchantPaymentDetail;
  verified: VerifiedPayment | null;
  terms: { amount: number | null; fee: number | null; claimAt: string | null };
  /** The price to show; null for a sats payment, and where its rate failed the check. */
  price: Price | null;
  /** Set once the rate is verified: sats figures then show their value beside them. */
  rated: RatedAmount | null;
  coin: string | null;
  /** The payment's coin was put on-chain: nothing here can move it any more. Null: not known. */
  stranded: boolean | null;
  checkoutUrl: string;
}) {
  const netSats = terms.amount === null || terms.fee === null ? null : terms.amount - terms.fee;
  const net = formatSats(netSats);
  // In a sentence the sats, which are what moves; in the amount slot the price first.
  const gross = formatSats(terms.amount);
  const total = priceFirst(price, terms.amount);
  const whole = { amount: total.main, amountNote: total.under };
  const received = { amount: net, amountNote: valueText(netSats, rated) };
  const arrives = day(terms.claimAt);

  if (stranded) {
    return (
      <StatusHero
        tone="warning"
        icon={<Unlink />}
        title="Funds forced off the network"
        description={`Someone moved this payment onto the Bitcoin blockchain, so it can't be paid out, refunded or reviewed from here. Only you and the customer can move it, together: contact support, and don't ship if you haven't yet.${coin ? " Another transfer to this payment is still here." : ""}`}
        {...whole}
      />
    );
  }

  // The watcher's flag alone (no unlocked key, or the network not read yet) does not tell whether it is
  // this payment's coin or another transfer: promise nothing.
  if (
    stranded === null &&
    payment.flags.includes("unrolled") &&
    ["awaiting_payment", "expired", "paid", "disputed"].includes(payment.status)
  ) {
    return (
      <StatusHero
        tone="warning"
        icon={<Unlink />}
        title="Check these funds first"
        description="Funds of this payment were moved onto the Bitcoin blockchain, where they can't be paid out from here. Unlock your account so this page can check whether they are the payment itself. Don't ship until then."
        {...whole}
      />
    );
  }

  // Funds arrived but the payment is unpaid, before and after the pay window ends: the whole amount
  // in a form that does not count (with a token, or expired or about to), or less than it.
  if (
    payment.paidAmount !== null &&
    (payment.status === "awaiting_payment" || payment.status === "expired")
  ) {
    const arrived = formatPrice(payment.paidAmount);
    if (terms.amount !== null && payment.paidAmount >= terms.amount) {
      return (
        <StatusHero
          tone="warning"
          icon={<Hourglass />}
          title="Arrived, but not paid yet"
          description={
            payment.flags.includes("carries_asset")
              ? `${arrived} arrived with a token attached, so it can't be paid out or refunded from here. Don't ship: contact support.`
              : payment.flags.includes("swept")
                ? `${arrived} arrived, but had already expired on the network. Don't ship: contact support to recover it.`
                : `${arrived} arrived about to expire on the network. Once renewed, usually by itself, it counts as paid. Don't ship until this says Paid.`
          }
          {...whole}
        />
      );
    }
    return (
      <StatusHero
        tone="warning"
        icon={<Hourglass />}
        title="Paid less than asked"
        description={`${formatPrice(payment.paidAmount)} of ${gross} arrived. Refund it, or keep it as it is once the review period ends.`}
        {...whole}
      />
    );
  }

  switch (payment.status) {
    case "created":
      return (
        <StatusHero
          tone="muted"
          icon={<Link2 />}
          title="Waiting for the customer"
          description={`Show them the QR or send the link. It can be opened until ${formatDateTime(payment.expiresAt)}.`}
          {...whole}
          actions={<CancelPaymentLinkButton id={payment.id} />}
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
            {/* Black on white with a quiet zone, so it scans in both themes. */}
            <div className="w-fit shrink-0 rounded-md bg-white p-3">
              <QRCodeSVG
                value={checkoutUrl}
                size={148}
                marginSize={1}
                title="QR code of the payment link"
              />
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <InputGroup>
                <InputGroupInput readOnly mono aria-label="Payment link" value={checkoutUrl} />
                <InputGroupAddon>
                  <CopyButton
                    value={checkoutUrl}
                    label="Copy payment link"
                    successText="Link copied"
                  />
                </InputGroupAddon>
              </InputGroup>
              <p className="text-xs text-muted-foreground">
                This is the customer&apos;s page. Opening it here would make this browser the payer.
              </p>
            </div>
          </div>
        </StatusHero>
      );

    case "awaiting_payment":
      return (
        <StatusHero
          tone="warning"
          icon={<Spinner />}
          title="Customer is paying"
          description="They have a few minutes to finish. This page updates by itself."
          {...whole}
        />
      );

    case "paid":
      if (payment.buyerRelease && coin) {
        return (
          <StatusHero
            tone="positive"
            icon={<ShieldCheck />}
            title="Customer confirmed"
            description={
              arrives
                ? `Get ${net} now instead of waiting until ${arrives}.`
                : `Get ${net} now instead of waiting for the review period to end.`
            }
            amountLabel="You receive"
            {...received}
            actions={
              <CosignReleaseCard
                paymentId={payment.id}
                verified={verified}
                outpoint={coin}
                buyerRelease={payment.buyerRelease}
              />
            }
          />
        );
      }
      return (
        <StatusHero
          tone="positive"
          icon={<CircleCheck />}
          title="Paid"
          description={
            arrives
              ? `${net} reach your wallet on ${arrives}, automatically.`
              : `${net} reach your wallet automatically when the review period ends.`
          }
          amountLabel="You receive"
          {...received}
        />
      );

    case "released": {
      const payout = payment.txids.at(-1);
      return (
        <StatusHero
          tone="positive"
          icon={<CircleCheck />}
          title="Paid out"
          description={`${net} ${payment.settledAt ? `reached your wallet on ${day(payment.settledAt)}` : "reached your wallet"}.`}
          amountLabel="You received"
          {...received}
          actions={
            <Button variant="outline" action="muted" asChild>
              <Link href={payout ? `/wallet?tx=${payout}` : "/wallet"}>
                <Wallet />
                View in wallet
              </Link>
            </Button>
          }
        />
      );
    }

    case "refunded": {
      const partial =
        payment.paidAmount !== null &&
        payment.refundedAmount !== null &&
        payment.refundedAmount < payment.paidAmount;
      return (
        <StatusHero
          tone="muted"
          icon={<Undo2 />}
          title={partial ? "Partially refunded" : "Refunded"}
          description={`${payment.refundedAmount === null ? "The payment" : formatPrice(payment.refundedAmount)} went back to the customer${payment.settledAt ? ` on ${day(payment.settledAt)}` : ""}.${partial ? " You received the rest, minus the service fee." : ""}`}
          amountLabel="Refunded"
          amount={payment.refundedAmount === null ? undefined : formatPrice(payment.refundedAmount)}
          amountNote={valueText(payment.refundedAmount, rated)}
        />
      );
    }

    case "disputed":
      return (
        <StatusHero
          tone="warning"
          icon={<Scale />}
          title="Under review"
          description="The customer asked for a review. Reply below; if you cannot agree, an independent reviewer decides."
          {...whole}
        />
      );

    case "resolved":
      return (
        <StatusHero
          tone="primary"
          icon={<Scale />}
          title="Review closed"
          description={`An independent reviewer closed the review${payment.settledAt ? ` on ${day(payment.settledAt)}` : ""}.`}
          {...whole}
        />
      );

    case "expired": {
      const cancelled = wasCancelled(payment);
      return (
        <StatusHero
          tone="muted"
          icon={<Link2Off />}
          title={cancelled ? "Link cancelled" : "Link expired"}
          description={
            cancelled
              ? "Nobody can pay this link anymore."
              : "The customer did not pay in time. Create a new payment to try again."
          }
          {...whole}
        />
      );
    }
  }
}
