"use client";

import type { VirtualCoin } from "@arkade-os/sdk";
import { ChevronDown, CircleCheck, Coins, RefreshCw, Unlink } from "lucide-react";

import { ClaimNowButton } from "@/components/claim-now-button";
import { CopyButton } from "@/components/common/copy-button";
import { TicketSection } from "@/components/common/ticket";
import { KEEP_RECEIPT_NOTE, KEEP_RECEIPT_WALLET_NOTE } from "@/components/receipt-code-card";
import { ReceiptDisputeDialog } from "@/components/receipt-dispute-dialog";
import { SaveReceiptButton } from "@/components/save-receipt-button";
import { RenewNowButton } from "@/components/renew-now-button";
import { FallbackNowButton } from "@/components/fallback-now-button";
import { advancedActions, canActOnOrder, formatWhen } from "@/components/receipt-presentation";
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
import { outpointOf } from "@/lib/contract/coins";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { coinContradicts, type PaymentStatus } from "@/lib/payment-status";
import type { ReceiptPdfData } from "@/lib/receipt-pdf";
import { formatPrice } from "@/lib/utils";

/**
 * The footer of the paper receipt: **Save receipt** when this device holds the receipt code (the
 * PDF carries it) and, only while the payment is protected, **Report a problem**. One note closes it. For a VERIFIED contract only.
 */
export function ReceiptOrderSection({
  pdfData,
  refundsToWallet,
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
  /** Refunds go to an address the buyer entered, not to the receipt's own wallet. */
  refundsToWallet: boolean;
}) {
  const coins = useReceiptCoin(verified, view.coinOutpoint);
  const claimAt = verified.params.claimAt * 1000;
  // Legacy: the payment's contract version needs the merchant's signature on `release`.
  const legacy = !verified.version.buyerOnlyRelease;
  const coin = coins.data?.coin ?? null;
  const outpoint = coin ? outpointOf(coin) : null;
  // From the coin and the verified date alone: the gateway's status must not hide the report.
  const showActions = coin !== null && outpoint !== null && canActOnOrder(coin, claimAt, nowMs);
  if (!showActions && !pdfData) return null;
  return (
    <TicketSection className="py-2">
      {pdfData && (
        <SaveReceiptButton
          data={pdfData}
          variant="solid"
          action="primary"
          size="lg"
          className="w-full"
        />
      )}
      {pdfData && (
        <p className="text-center text-sm text-pretty">
          {refundsToWallet ? KEEP_RECEIPT_WALLET_NOTE : KEEP_RECEIPT_NOTE}
        </p>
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
              reasonStored={view.disputeOpened}
            />
          </div>
        </>
      )}
      {showActions && (
        <p className="text-center text-xs text-pretty text-muted-foreground">
          You can report a problem until {formatWhen(claimAt)}. After that {merchant} is paid
          automatically.
        </p>
      )}
    </TicketSection>
  );
}

/** What the actions need of the gateway's answer: only a hint and words, so it can also be made up. */
export type ReceiptView = Pick<CheckoutView, "id" | "status" | "coinOutpoint" | "disputeOpened">;

/**
 * Under the paper receipt, for a VERIFIED contract only: what went wrong with the coin (not found,
 * paid twice, put on-chain) and, where there is no paper receipt to offer it (`reportHere`), "Report a
 * problem" while the payment is protected. Everything depends on the coins this browser found at the
 * verified contract, the verified dates and its clock; the gateway's status only words the messages.
 * System upkeep (paying the merchant after the protection period, taking an undecided refund,
 * renewing the coin) hides under a collapsed "Advanced" and shows only when it is actually available.
 */
export function ReceiptReleaseCard({
  view,
  verified,
  privateKey,
  merchant,
  nowMs,
  reportHere,
}: {
  view: ReceiptView;
  verified: VerifiedPayment;
  privateKey: string;
  merchant: string;
  nowMs: number;
  /** False under the paper receipt, whose footer (`ReceiptOrderSection`) has "Report a problem". */
  reportHere: boolean;
}) {
  const coins = useReceiptCoin(verified, view.coinOutpoint);
  const claimAt = verified.params.claimAt * 1000;
  const status = view.status as PaymentStatus;

  if (coins.isPending) return null;
  const coin = coins.data?.coin ?? null;
  const disputed = coins.data?.disputed ?? null;
  const disputeTxid = coins.data?.disputeTxid ?? null;
  const funded = coins.data?.funded ?? [];
  const paidTwice = funded.length > 1 && (
    <PaidMoreThanOnce funded={funded} current={coin} claimAt={claimAt} merchant={merchant} />
  );
  const stranded = coins.data?.stranded && (
    <MoneyOffNetwork
      value={coins.data.stranded.value}
      merchant={merchant}
      unpaid={status === "awaiting_payment" || status === "expired"}
    />
  );
  if (stranded && !coin && !disputed) return stranded;
  // Nothing left in either contract and the gateway says it ended: nothing to do or to warn about.
  const over = ["released", "refunded", "resolved", "disputed"].includes(status);
  if (!coins.isError && !coin && !disputed && over) return null;
  if (coins.isError || (!coin && !disputed)) {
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

  const can = advancedActions({
    openCoin: coin,
    disputedCoin: disputed,
    claimAtMs: claimAt,
    arbitrateByMs: verified.params.arbitrateBy * 1000,
    renewalWindowMs: verified.params.renewalWindow * 1000,
    nowMs,
  });
  const renewing = can.renew === "open" ? coin : can.renew === "disputed" ? disputed : null;

  return (
    <div className="space-y-4">
      {stranded}
      {paidTwice}
      {coin && disputed && (
        <Alert action="warning" icon={<Coins />}>
          <AlertTitle>Another {formatPrice(coin.value)} is not under review</AlertTitle>
          <AlertDescription>
            You paid more than once and reported only one of the payments. This one goes to{" "}
            {merchant} on {formatWhen(claimAt)} unless you report it too, or {merchant} refunds it
            before.
          </AlertDescription>
        </Alert>
      )}
      {coin && !disputed && coinContradicts(status, { at: "open", value: coin.value }) && (
        <Alert action="warning" icon={<Coins />}>
          <AlertTitle>{formatPrice(coin.value)} is still held for you</AlertTitle>
          <AlertDescription>
            The network still shows this money in the payment, whatever the status above says.
          </AlertDescription>
        </Alert>
      )}
      {reportHere && coin && canActOnOrder(coin, claimAt, nowMs) && (
        <div className="flex flex-col items-center gap-1 text-center">
          <ReceiptDisputeDialog
            paymentId={view.id}
            verified={verified}
            coin={coin}
            outpoint={outpointOf(coin)}
            privateKey={privateKey}
            merchant={merchant}
            reasonStored={view.disputeOpened}
          />
          <p className="text-xs text-pretty text-muted-foreground">
            You can report a problem until {formatWhen(claimAt)}. After that {merchant} is paid
            automatically.
          </p>
        </div>
      )}
      {/* On hold, but the message never reached the gateway (or it says so): send it again. */}
      {!coin && disputed && disputeTxid && !view.disputeOpened && claimAt > nowMs && (
        <div className="flex flex-col items-center gap-1 text-center">
          <ReceiptDisputeDialog
            paymentId={view.id}
            verified={verified}
            coin={disputed}
            outpoint={outpointOf(disputed)}
            privateKey={privateKey}
            merchant={merchant}
            reasonStored={false}
            onHoldTxid={disputeTxid}
          />
          <p className="text-xs text-pretty text-muted-foreground">
            Your payment is on hold, but the reviewer has no message from you yet.
          </p>
        </div>
      )}
      {(can.settle || can.fallback || renewing) && (
        <Collapsible>
          <CollapsibleTrigger className="group flex items-center gap-1.5 text-sm text-muted-foreground">
            Advanced
            <ChevronDown className="size-4 transition-transform group-aria-expanded:rotate-180 motion-reduce:transition-none" />
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-3 pt-3">
            {can.fallback && disputed && (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  The reviewer&apos;s deadline has passed without a decision. Your money comes back
                  to you automatically, minus the service fee; you can also trigger it now.
                </p>
                <FallbackNowButton
                  paymentId={view.id}
                  verified={verified}
                  outpoint={outpointOf(disputed)}
                />
              </div>
            )}
            {can.settle && coin && (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  The protection period is over. {merchant} is paid automatically; you can also
                  trigger it now.
                </p>
                <ClaimNowButton
                  paymentId={view.id}
                  verified={verified}
                  outpoint={outpointOf(coin)}
                  label="Pay the merchant now"
                />
              </div>
            )}
            {renewing && (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  Your payment is refreshed automatically. You can also refresh it now.
                </p>
                <RenewNowButton
                  paymentId={view.id}
                  verified={verified}
                  outpoint={outpointOf(renewing)}
                />
              </div>
            )}
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}

/** The buyer's money was put on-chain: nothing on this page can move it, so it offers no action. */
function MoneyOffNetwork({
  value,
  merchant,
  unpaid,
}: {
  value: number;
  merchant: string;
  /** The payment never counted as paid: the buyer might think of paying again. */
  unpaid: boolean;
}) {
  return (
    <Alert action="warning" icon={<Unlink />}>
      <AlertTitle>{formatPrice(value)} can&apos;t be moved from this page</AlertTitle>
      <AlertDescription>
        {unpaid && "Do not pay again. "}Someone moved this money onto the Bitcoin blockchain. It can
        no longer be reported or refunded here: only you and {merchant} can move it, together. Keep
        your receipt code, you will need it, and contact {merchant}.
      </AlertDescription>
    </Alert>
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
