"use client";

import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@tkstudio/design-system";
import { ChevronDown, ExternalLink } from "lucide-react";

import { ClaimNowButton } from "@/components/claim-now-button";
import { CopyButton } from "@/components/common/copy-button";
import { DetailList, DetailRow } from "@/components/common/detail-row";
import { formatDateTime } from "@/components/common/format";
import { flagText, type FlagContext } from "@/lib/payment-flag-text";
import { RenewNowButton } from "@/components/renew-now-button";
import type { MerchantPaymentDetail } from "@/hooks/payments";
import type { VerifiedPayment } from "@/lib/contract/verify";
import type { PaymentFlag } from "@/lib/payment-flags";
import { rateText } from "@/lib/rate/current";
import type { RateCheck } from "@/lib/rate/check";
import { formatPrice } from "@/lib/utils";

// The same explorer the wallet links its rows to.
const EXPLORER_TX = "https://explorer.mutinynet.arkade.sh/tx/";

function Funds({
  title,
  outpoint,
  value,
  note,
  children,
}: {
  title: string;
  outpoint: string;
  value: number | null;
  note?: string;
  children?: React.ReactNode;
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
          <CopyButton value={outpoint} label="Copy outpoint" />
        </div>
        {note && <p className="text-xs text-muted-foreground">{note}</p>}
      </div>
      {children && <div className="flex flex-wrap gap-4">{children}</div>}
    </div>
  );
}

/**
 * Everything the system handles on its own, collapsed: the funds (coins and outpoints) with
 * "Claim now" and "Renew now" for the rare case something is stuck, the contract's deadlines and
 * addresses, the raw transaction ids (with explorer links) and the flags nobody can act on.
 */
export function PaymentTechnicalDetails({
  payment,
  verified,
  terms,
  coin,
  rated,
  hiddenFlags,
  defaultOpen = false,
}: {
  payment: MerchantPaymentDetail & Pick<FlagContext, "ownCoinLive">;
  verified: VerifiedPayment | null;
  terms: { claimAt: string | null; arbitrateBy: string | null; address: string | null };
  /** The payment's own coin (`txid:vout`) while it is still in a contract. */
  coin: string | null;
  /** The rate of a priced payment, once verified in this browser. */
  rated: Extract<RateCheck, { status: "ok" }> | null;
  /** Flags the merchant cannot act on (the actionable ones are shown on the page). */
  hiddenFlags: PaymentFlag[];
  /** Open on arrival (something here needs doing). */
  defaultOpen?: boolean;
}) {
  const renewOpens =
    verified && payment.vtxoExpiresAt
      ? new Date(Date.parse(payment.vtxoExpiresAt) - verified.params.renewalWindow * 1000)
      : null;

  return (
    <Collapsible defaultOpen={defaultOpen}>
      <Card className="gap-0">
        <CardHeader>
          <CollapsibleTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              action="muted"
              className="-mx-3 h-auto justify-between px-3 py-1"
            >
              <CardTitle>Technical details</CardTitle>
              <ChevronDown aria-hidden />
            </Button>
          </CollapsibleTrigger>
        </CardHeader>
        <CollapsibleContent>
          {/* `relative` keeps the absolutely positioned `sr-only` labels inside the collapsed area:
              without it they escape its overflow and stretch the page. */}
          <CardContent className="relative flex flex-col gap-6 pt-6">
            {(coin || payment.extraCoins.length > 0) && (
              <div className="flex flex-col gap-3">
                <p className="text-sm text-muted-foreground">
                  Paying out and renewing run on their own every 15 minutes. Use these only if a
                  payment looks stuck; each one checks the network first and does nothing if the
                  funds already moved.
                </p>
                {coin && (
                  <Funds
                    title="Payment funds"
                    outpoint={coin}
                    value={payment.paidAmount}
                    note={`Network expiry ${formatDateTime(payment.vtxoExpiresAt)}`}
                  >
                    {payment.status !== "disputed" && (
                      <ClaimNowButton paymentId={payment.id} verified={verified} outpoint={coin} />
                    )}
                    <RenewNowButton
                      paymentId={payment.id}
                      verified={verified}
                      outpoint={coin}
                      opensAt={renewOpens}
                    />
                  </Funds>
                )}
                {payment.extraCoins.map((extra) => (
                  <Funds
                    key={extra.outpoint}
                    title="Extra payment"
                    outpoint={extra.outpoint}
                    value={extra.value}
                  />
                ))}
              </div>
            )}

            <DetailList>
              {rated && (
                <>
                  <DetailRow label="Exchange rate">
                    {rateText(rated.price.currency, rated.rate) ?? "—"}
                  </DetailRow>
                  <DetailRow label="Rate fixed">
                    {formatDateTime(new Date(rated.rate.fixedAt * 1000).toISOString())}
                  </DetailRow>
                </>
              )}
              <DetailRow label="Review period ends">{formatDateTime(terms.claimAt)}</DetailRow>
              <DetailRow label="Independent reviewer deadline">
                {formatDateTime(terms.arbitrateBy)}
              </DetailRow>
              <DetailRow label="Contract address" mono>
                {terms.address ?? "—"}
              </DetailRow>
              <DetailRow label="Customer refund address" mono>
                {payment.buyerRefundAddress ?? "—"}
              </DetailRow>
            </DetailList>

            {payment.txids.length > 0 && (
              <div className="flex flex-col gap-2">
                <p className="text-sm font-sans-medium text-foreground">Transactions</p>
                <ul className="flex flex-col gap-1">
                  {payment.txids.map((txid) => (
                    <li key={txid} className="flex items-center gap-1">
                      <a
                        href={`${EXPLORER_TX}${txid}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex min-w-0 flex-1 items-center gap-1 font-mono text-xs text-muted-foreground hover:text-foreground hover:underline"
                        title={txid}
                      >
                        <span className="truncate">{txid}</span>
                        <ExternalLink className="size-3 shrink-0" aria-hidden />
                        <span className="sr-only">(opens the explorer in a new tab)</span>
                      </a>
                      <CopyButton value={txid} label="Copy transaction id" />
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {hiddenFlags.length > 0 && (
              <ul className="flex flex-col gap-1.5 text-sm text-muted-foreground">
                {hiddenFlags.map((flag) => (
                  <li key={flag}>
                    <span className="font-sans-medium text-foreground">
                      {flagText(flag, payment).label}:
                    </span>{" "}
                    {flagText(flag, payment).text}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}
