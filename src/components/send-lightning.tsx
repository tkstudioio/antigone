"use client";

import { ArrowUpRight, Zap } from "lucide-react";
import { match } from "ts-pattern";
import {
  Alert,
  AlertDescription,
  Button,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Muted,
  Spinner,
  Typography,
} from "@tkstudio/design-system";

import { formatDateTime } from "@/components/common/format";
import { Ticket, TicketRow, TicketSection } from "@/components/common/ticket";
import { WalletSuccess } from "@/components/wallet-success";
import {
  usePayLightning,
  useWalletSwaps,
  type WalletLightningPlan,
} from "@/hooks/wallet-lightning";
import { formatPrice } from "@/lib/utils";
import { shortenAddress } from "@/lib/wallet/activity";

/** What leaves the wallet and who gets it, from the solver's checked quote. */
export function SendLightningReview({
  plan,
  onBack,
  onReviewAgain,
  onPaid,
}: {
  plan: WalletLightningPlan;
  onBack: () => void;
  /** Asks for a new price: a quote lasts about two minutes and pays once. */
  onReviewAgain: () => void;
  onPaid: (swapId: string) => void;
}) {
  const pay = usePayLightning();
  return (
    <Ticket icon={<Zap />}>
      <TicketSection className="items-center gap-1 text-center">
        <DialogTitle className="leading-snug text-balance break-all">
          {plan.address ?? "Lightning invoice"}
        </DialogTitle>
        <Typography variant="figure" className="text-4xl">
          {formatPrice(plan.sats)}
        </Typography>
        <DialogDescription>Over Lightning</DialogDescription>
      </TicketSection>
      <TicketSection>
        <dl className="flex flex-col gap-3">
          <TicketRow label="Invoice">
            <span className="font-mono text-xs" title={plan.bolt11}>
              {shortenAddress(plan.bolt11, 14, 8)}
            </span>
          </TicketRow>
          <TicketRow label="Lightning fee">{formatPrice(plan.feeSats)}</TicketRow>
          <TicketRow label="Leaves your wallet">{formatPrice(plan.giveSats)}</TicketRow>
          <TicketRow label="Stays in your wallet">{formatPrice(plan.leftover)}</TicketRow>
        </dl>
        <Muted className="text-xs">
          A withdrawal that arrives cannot be undone. One that does not go through comes back to
          this wallet; that can take a few hours.
        </Muted>
      </TicketSection>
      <TicketSection>
        {pay.error && (
          <Alert action="negative">
            <AlertDescription>
              {pay.error.message || "The withdrawal could not be started."}
            </AlertDescription>
          </Alert>
        )}
        {pay.error ? (
          <Button size="lg" onClick={onReviewAgain}>
            Review again
          </Button>
        ) : (
          <Button
            size="lg"
            loading={pay.isPending}
            onClick={() => pay.mutate(plan, { onSuccess: onPaid })}
          >
            Withdraw {formatPrice(plan.sats)}
          </Button>
        )}
        <Button variant="ghost" action="muted" disabled={pay.isPending} onClick={onBack}>
          Back
        </Button>
      </TicketSection>
    </Ticket>
  );
}

/** Follows a payment that left the wallet until it arrives or turns back. */
export function SendLightningProgress({
  swapId,
  sats,
  onViewTransaction,
  onDone,
}: {
  swapId: string;
  sats: number;
  onViewTransaction?: (txid: string) => void;
  onDone: () => void;
}) {
  const swaps = useWalletSwaps();
  const found = swaps.data?.find((s) => s.id === swapId);
  const swap = found?.direction === "send" ? found : null;
  const status = swap?.status ?? "sending";
  const back = swap ? formatDateTime(new Date(swap.refundAtSec * 1000).toISOString()) : null;
  const txid = swap?.fundingTxid;

  const heading = (title: string, icon: React.ReactNode, text: string) => (
    <DialogHeader className="items-center gap-3 pt-6 text-center">
      {icon}
      <DialogTitle>{title}</DialogTitle>
      <DialogDescription>{text}</DialogDescription>
    </DialogHeader>
  );

  return (
    <>
      <div aria-live="polite">
        {match(status)
          .with("paid", () => (
            <WalletSuccess title="Withdrawal sent" amount={sats}>
              <Muted className="text-xs">Over Lightning · fee {formatPrice(swap!.feeSats)}</Muted>
            </WalletSuccess>
          ))
          .with("sending", () =>
            heading(
              `Withdrawing ${formatPrice(sats)}…`,
              <Spinner />,
              `You can close this window: the withdrawal goes on. If it does not go through, the sats come back${
                back ? ` after ${back}` : " in a few hours"
              }, while the app is open and unlocked in this browser.`
            )
          )
          .with("unsent", () =>
            heading(
              "Nothing was withdrawn",
              <ArrowUpRight className="size-6 text-muted-foreground" />,
              "The withdrawal was refused before anything left your wallet."
            )
          )
          .with("returned", () =>
            heading(
              "The withdrawal did not go through",
              <Zap className="size-6 text-muted-foreground" />,
              "The sats are back in your wallet."
            )
          )
          .with("returning", "stuck", () =>
            heading(
              "The withdrawal did not go through",
              <Zap className="size-6 text-warning-text" />,
              `The sats are not back in your wallet yet${
                back ? `: that can happen from ${back}` : ""
              }. Your wallet page shows where they are.`
            )
          )
          .exhaustive()}
      </div>
      <DialogFooter className="sm:flex-col">
        {txid && onViewTransaction && (
          <Button
            variant="outline"
            action="muted"
            className="w-full"
            onClick={() => onViewTransaction(txid)}
          >
            View transaction
          </Button>
        )}
        <Button className="w-full" onClick={onDone}>
          {status === "sending" ? "Close" : "Done"}
        </Button>
      </DialogFooter>
    </>
  );
}
