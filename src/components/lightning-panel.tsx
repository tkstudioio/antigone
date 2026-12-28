"use client";

import { useRef, useState, type ReactNode } from "react";
import { match } from "ts-pattern";

import { CopyRow, QrBox } from "@/components/checkout-pay-step";
import { formatWhen } from "@/components/receipt-presentation";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  SegmentedControl,
  SegmentedControlItem,
  Spinner,
} from "@tkstudio/design-system";
import type { useLightningPayment } from "@/hooks/lightning";
import { maxLightningFee } from "@/lib/lightning/guards";
import type { LightningStage } from "@/lib/lightning/stage";
import { expiryProgress } from "@/lib/pay-page-stage";
import { formatPrice } from "@/lib/utils";

type Method = "arkade" | "lightning";

/** Past these the sats are on their way: an Arkade QR would invite a second payment. */
const MONEY_MOVING = ["settling", "claimed", "forwarding", "forwarded"];

/** Said on every method and stage: whatever is offered below it could be a second payment. */
export function MaybePaidNotice({ until }: { until: number | null }) {
  if (until === null) return null;
  return (
    <Alert action="warning">
      <AlertTitle>Did you already pay a Lightning invoice?</AlertTitle>
      <AlertDescription>
        We have not seen a payment. If you paid, keep this page open, or reload it, and do not pay
        again: the payment completes here, or your Lightning wallet should get the money back after{" "}
        {formatWhen(until)}.
      </AlertDescription>
    </Alert>
  );
}

/** The "Arkade" | "Lightning" switch of the pay step. Without Lightning it is just `arkade`. */
export function PaymentMethods({
  lightning,
  offered,
  amount,
  nowMs,
  arkade,
}: {
  lightning: ReturnType<typeof useLightningPayment>;
  /** A new Lightning payment can be started now. */
  offered: boolean;
  amount: number;
  nowMs: number;
  arkade: ReactNode;
}) {
  const [method, setMethod] = useState<Method | null>(null);
  const prepared = useRef(false);
  const { stage, activity, maybePaidUntil } = lightning;
  const fundsWaiting = activity === "funds-waiting";
  const forced = fundsWaiting || MONEY_MOVING.includes(stage.kind);
  // A started swap keeps its tab when a new one could no longer be offered.
  const available = offered || forced || !["idle", "quoting", "quoted"].includes(stage.kind);
  if (!available) {
    return (
      <div className="space-y-5">
        <MaybePaidNotice until={maybePaidUntil.arkade} />
        {arkade}
      </div>
    );
  }
  const maybePaid = maybePaidUntil.lightning !== null;
  // Not chosen yet: an invoice that is live or may have been paid opens on its own tab.
  const shown: Method = forced
    ? "lightning"
    : (method ?? (stage.kind === "invoice" || maybePaid ? "lightning" : "arkade"));

  function select(next: Method) {
    setMethod(next);
    if (next !== "lightning" || prepared.current) return;
    prepared.current = true;
    lightning.prepare();
  }

  return (
    <div className="space-y-5">
      <MaybePaidNotice until={maybePaidUntil[shown]} />
      <SegmentedControl
        aria-label="Payment method"
        value={shown}
        onValueChange={(next) => select(next as Method)}
      >
        <SegmentedControlItem value="arkade">Arkade</SegmentedControlItem>
        <SegmentedControlItem value="lightning">Lightning</SegmentedControlItem>
      </SegmentedControl>
      {shown === "arkade" ? (
        arkade
      ) : (
        <LightningPanel
          stage={stage}
          amount={amount}
          nowMs={nowMs}
          maybePaid={maybePaid}
          fundsWaiting={fundsWaiting}
          onCreate={lightning.createInvoice}
          onComplete={lightning.complete}
          completing={lightning.completing}
        />
      )}
    </div>
  );
}

function Busy({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-center gap-2 text-sm text-muted-foreground">
      <Spinner />
      {children}
    </p>
  );
}

export function LightningPanel({
  stage,
  amount,
  nowMs,
  late = false,
  maybePaid = false,
  fundsWaiting = false,
  onCreate,
  onComplete,
  completing,
}: {
  stage: LightningStage;
  amount: number;
  nowMs: number;
  /** The pay window ended: nothing new is created. */
  late?: boolean;
  /** `MaybePaidNotice` is shown above. */
  maybePaid?: boolean;
  /** The sats wait in the payment wallet: no new invoice can replace them. */
  fundsWaiting?: boolean;
  onCreate(): void;
  onComplete(): void;
  completing: boolean;
}) {
  if (stage.kind === "idle" && late) return null;

  const complete = (label: string) => (
    <Button type="button" loading={completing} onClick={onComplete}>
      {label}
    </Button>
  );

  return (
    <section className="space-y-4">
      <h2 className="font-sans-semibold text-base">Pay with Lightning</h2>
      <div className="space-y-4" aria-live="polite">
        {match(stage)
          .with({ kind: "idle" }, { kind: "quoting" }, () => (
            <Busy>Getting the Lightning fee…</Busy>
          ))
          .with({ kind: "quoted" }, ({ feeSats, invoiceSats }) => (
            <>
              <p className="text-sm">
                Lightning fee: {formatPrice(feeSats)} (paid to the Lightning provider). You pay{" "}
                {formatPrice(invoiceSats)} in total; the merchant receives the full{" "}
                {formatPrice(amount)}.
              </p>
              {!late && (
                <Button type="button" onClick={onCreate}>
                  Get Lightning invoice
                </Button>
              )}
            </>
          ))
          .with({ kind: "creating" }, () => <Busy>Creating your invoice…</Busy>)
          .with({ kind: "invoice" }, ({ bolt11, invoiceSats, feeSats, expiresAtMs }) => (
            <>
              <QrBox value={`lightning:${bolt11}`} title="QR code of the Lightning invoice" />
              <CopyRow label="Lightning invoice" value={bolt11} />
              <p className="text-sm font-medium">
                Pay exactly {formatPrice(invoiceSats)} ({formatPrice(amount)} +{" "}
                {formatPrice(feeSats)} fee)
              </p>
              {/* A ticking countdown must not be read out every second. */}
              <p className="text-sm text-muted-foreground" aria-live="off">
                Invoice expires in {expiryProgress(expiresAtMs, 0, nowMs).label}
              </p>
              <p className="text-sm text-muted-foreground">
                Keep this page open until the payment completes.
              </p>
            </>
          ))
          .with({ kind: "settling" }, () => <Busy>Payment received, completing…</Busy>)
          .with({ kind: "claimed" }, () => (
            <>
              <p className="text-sm">
                Your Lightning payment arrived. Complete it to pay the merchant.
              </p>
              {complete("Complete payment")}
            </>
          ))
          .with({ kind: "forwarding" }, () => <Busy>Completing your payment…</Busy>)
          .with({ kind: "forwarded" }, ({ txid }) => (
            <>
              <Busy>Payment sent, confirming…</Busy>
              <p className="font-mono text-xs break-all">{txid}</p>
            </>
          ))
          .with({ kind: "invoice-expired" }, () => (
            <>
              <p className="text-sm">
                This invoice is no longer valid.
                {!maybePaid &&
                  " If you paid it, your Lightning wallet should have the money back: check it first."}
              </p>
              {!late && (
                <Button type="button" onClick={onCreate}>
                  {maybePaid ? "I didn't pay it: new invoice" : "New invoice"}
                </Button>
              )}
            </>
          ))
          .with({ kind: "refused" }, ({ reason }) => (
            <>
              <p className="text-sm text-negative-text">
                {match(reason)
                  .with(
                    "fee",
                    () =>
                      `The Lightning fee is above the limit (max ${formatPrice(maxLightningFee(amount))}). Pay with an Arkade wallet instead.`
                  )
                  .with(
                    "unavailable",
                    () =>
                      "Lightning is not available for this payment right now. Pay with an Arkade wallet instead."
                  )
                  .with(
                    "already-funded",
                    "already-forwarded",
                    "status",
                    () =>
                      "This order is already paid, or can no longer be paid. The money you sent over Lightning is still yours: send it to your own wallet below."
                  )
                  .with(
                    "claim-soon",
                    () =>
                      "The protection period of this payment is about to end, so it was not completed. The money is still yours: send it to your own wallet below."
                  )
                  .with(
                    "insufficient",
                    () =>
                      `Less than ${formatPrice(amount)} arrived over Lightning, so the payment was not completed.`
                  )
                  .exhaustive()}
              </p>
              {reason === "insufficient" && complete("Try again")}
            </>
          ))
          .with({ kind: "failed" }, ({ error }) => (
            <>
              <p className="text-sm text-negative-text">{error}</p>
              {/* With funds waiting, "Complete payment" on the wallet card is the retry. */}
              {!late && !fundsWaiting && (
                <Button type="button" variant="outline" action="muted" onClick={onCreate}>
                  Try again
                </Button>
              )}
            </>
          ))
          .exhaustive()}
      </div>
    </section>
  );
}
