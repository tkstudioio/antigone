"use client";

import type { VirtualCoin } from "@arkade-os/sdk";
import { ChevronDown, CircleCheck, Coins, RefreshCw } from "lucide-react";

import { ClaimNowButton } from "@/components/claim-now-button";
import { CopyButton } from "@/components/common/copy-button";
import { TicketSection } from "@/components/common/ticket";
import { DownloadReceiptButton } from "@/components/download-receipt-button";
import { ReceiptDisputeDialog } from "@/components/receipt-dispute-dialog";
import { RenewNowButton } from "@/components/renew-now-button";
import { canActOnOrder, formatWhen } from "@/components/receipt-presentation";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@tkstudio/design-system";
import { useReceiptCoin, type CheckoutView } from "@/hooks/checkout";
import type { VerifiedPayment } from "@/lib/contract/verify";
import type { ReceiptPdfData } from "@/lib/receipt-pdf";
import { formatPrice } from "@/lib/utils";

const outpointOf = (coin: { txid: string; vout: number }) => `${coin.txid}:${coin.vout}`;

/**
 * The footer of the paper receipt: **Download receipt** when this device holds the receipt code (the
 * PDF carries it) and, only while the payment is protected, **Report a problem**. One note closes it. For a VERIFIED contract only.
 */
export function ReceiptOrderSection({
  pdfData,
  view,
  verified,
  privateKey,
  merchant,
  nowMs,
}: {
  view: CheckoutView;
  verified: VerifiedPayment;
  privateKey: string;
  merchant: string;
  nowMs: number;
  /** The PDF's content, when this device holds the receipt code. */
  pdfData: ReceiptPdfData | null;
}) {
  const coins = useReceiptCoin(verified, view.coinOutpoint);
  const claimAt = verified.params.claimAt * 1000;
  // Legacy: the payment's contract version needs the merchant's signature on `release`.
  const legacy = !verified.version.buyerOnlyRelease;
  const coin = coins.data?.coin ?? null;
  const outpoint = coin ? outpointOf(coin) : null;
  const canAct = !view.disputeOpened && canActOnOrder(view.status, claimAt, nowMs);
  const showActions = canAct && coin !== null && outpoint !== null;
  if (!showActions && !pdfData) return null;
  return (
    <TicketSection className="py-2">
      {pdfData && (
        <DownloadReceiptButton
          data={pdfData}
          variant="solid"
          action="primary"
          size="lg"
          className="w-full"
        />
      )}
      {showActions && (
        <>
          {legacy && view.buyerRelease && (
            <p className="flex items-center gap-2 text-sm text-positive-text">
              <CircleCheck className="size-4 shrink-0" />
              You closed this order. {merchant} collects the payment when they confirm too.
            </p>
          )}
          <div className="flex justify-center">
            <ReceiptDisputeDialog
              paymentId={view.id}
              verified={verified}
              coin={coin}
              outpoint={outpoint}
              privateKey={privateKey}
              merchant={merchant}
            />
          </div>
        </>
      )}
      <p className="text-center text-xs text-pretty text-muted-foreground">
        {showActions && (
          <>
            You can report a problem until {formatWhen(claimAt)}. After that {merchant} is paid
            automatically.{" "}
          </>
        )}
        {pdfData && "Save the PDF: without it this receipt cannot be recovered, not even by us."}
      </p>
    </TicketSection>
  );
}

/**
 * Under the paper receipt, for a VERIFIED contract only: what went wrong with the coin (not found,
 * paid twice). System upkeep (paying the merchant after the protection period, renewing the coin)
 * hides under a collapsed "Advanced" and shows only when it is actually available.
 */
export function ReceiptReleaseCard({
  view,
  verified,
  merchant,
  nowMs,
}: {
  view: CheckoutView;
  verified: VerifiedPayment;
  merchant: string;
  nowMs: number;
}) {
  const coins = useReceiptCoin(verified, view.coinOutpoint);
  const claimAt = verified.params.claimAt * 1000;

  if (view.disputeOpened || coins.isPending) return null;
  const coin = coins.data?.coin ?? null;
  const funded = coins.data?.funded ?? [];
  const paidTwice = funded.length > 1 && (
    <PaidMoreThanOnce funded={funded} current={coin} claimAt={claimAt} merchant={merchant} />
  );
  if (coins.isError || !coin) {
    return (
      <Alert action="muted" icon={<RefreshCw />}>
        <AlertTitle>We can&apos;t check this payment right now</AlertTitle>
        <AlertDescription className="space-y-2">
          <p>
            {coins.isError
              ? "The network could not be reached from this browser."
              : `Nothing could be matched to this payment yet. If you paid, contact ${merchant}.`}
          </p>
          <Button
            type="button"
            variant="outline"
            action="muted"
            size="sm"
            onClick={() => coins.refetch()}
          >
            Check again
          </Button>
          {paidTwice}
        </AlertDescription>
      </Alert>
    );
  }

  const outpoint = outpointOf(coin);
  const expiresAt = coin.expiresAt?.getTime() ?? null;
  const renewOpens = expiresAt === null ? null : expiresAt - verified.params.renewalWindow * 1000;
  const canSettle = view.status === "paid" && claimAt <= nowMs;
  const canRenew = renewOpens !== null && renewOpens <= nowMs;
  if (!paidTwice && !canSettle && !canRenew) return null;

  return (
    <div className="space-y-4">
      {paidTwice}
      {(canSettle || canRenew) && (
        <Collapsible>
          <CollapsibleTrigger className="group flex items-center gap-1.5 text-sm text-muted-foreground">
            Advanced
            <ChevronDown className="size-4 transition-transform group-aria-expanded:rotate-180 motion-reduce:transition-none" />
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-3 pt-3">
            {canSettle && (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  The protection period is over. {merchant} is paid automatically; you can also
                  trigger it now.
                </p>
                <ClaimNowButton
                  paymentId={view.id}
                  verified={verified}
                  outpoint={outpoint}
                  label="Pay the merchant now"
                />
              </div>
            )}
            {canRenew && (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  Your payment is refreshed automatically. You can also refresh it now.
                </p>
                <RenewNowButton paymentId={view.id} verified={verified} outpoint={outpoint} />
              </div>
            )}
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}

/** More than one funded coin at the contract: the buyer paid more than once. */
function PaidMoreThanOnce({
  funded,
  current,
  claimAt,
  merchant,
}: {
  funded: VirtualCoin[];
  current: VirtualCoin | null;
  claimAt: number;
  merchant: string;
}) {
  return (
    <Alert action="negative" icon={<Coins />}>
      <AlertTitle>You paid more than once</AlertTitle>
      <AlertDescription>
        <p>
          Ask {merchant} to refund the extra payments before {formatWhen(claimAt)}: after that they
          are paid to the merchant with this one.
        </p>
        <ul className="space-y-1">
          {funded.map((c) => (
            <li key={outpointOf(c)} className="flex items-center gap-1">
              {formatPrice(c.value)}
              {current && outpointOf(c) === outpointOf(current) && " (this payment)"}
              <CopyButton value={outpointOf(c)} label="Copy transfer reference" />
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}
