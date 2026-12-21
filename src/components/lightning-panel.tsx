"use client";

import { useRef, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { match } from "ts-pattern";

import { CopyField, QrBox } from "@/components/checkout-pay-step";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { useLightningPayment } from "@/hooks/lightning";
import { maxLightningFee } from "@/lib/lightning/guards";
import type { LightningStage } from "@/lib/lightning/stage";
import { expiryProgress } from "@/lib/pay-page-stage";
import { formatPrice } from "@/lib/utils";

type Method = "arkade" | "lightning";

/** Past these the sats are on their way: an Arkade QR would invite a second payment. */
const MONEY_MOVING = ["settling", "claimed", "forwarding", "forwarded"];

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
  const { stage, activity } = lightning;
  const fundsWaiting = activity === "funds-waiting";
  const forced = fundsWaiting || MONEY_MOVING.includes(stage.kind);
  // A started swap keeps its tab when a new one could no longer be offered.
  const available = offered || forced || !["idle", "quoting", "quoted"].includes(stage.kind);
  if (!available) return arkade;
  // Not chosen yet: a live invoice (after a reload) opens on its own tab.
  const shown: Method = forced
    ? "lightning"
    : (method ?? (stage.kind === "invoice" ? "lightning" : "arkade"));

  function select(next: Method) {
    setMethod(next);
    if (next !== "lightning" || prepared.current) return;
    prepared.current = true;
    lightning.prepare();
  }

  return (
    <div className="space-y-3">
      <SegmentedControl
        aria-label="Payment method"
        value={shown}
        onValueChange={select}
        options={[
          { value: "arkade", label: "Arkade" },
          { value: "lightning", label: "Lightning" },
        ]}
      />
      {shown === "arkade" ? (
        arkade
      ) : (
        <LightningPanel
          stage={stage}
          amount={amount}
          nowMs={nowMs}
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
      <Loader2 className="size-4 animate-spin" />
      {children}
    </p>
  );
}

export function LightningPanel({
  stage,
  amount,
  nowMs,
  late = false,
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
  /** The sats wait in the payment wallet: no new invoice can replace them. */
  fundsWaiting?: boolean;
  onCreate(): void;
  onComplete(): void;
  completing: boolean;
}) {
  if (stage.kind === "idle" && late) return null;

  const complete = (label: string) => (
    <Button type="button" disabled={completing} onClick={onComplete}>
      {completing && <Loader2 className="animate-spin" />}
      {label}
    </Button>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Pay with Lightning</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4" aria-live="polite">
        {match(stage)
          .with({ kind: "idle" }, { kind: "quoting" }, () => (
            <Busy>Getting the Lightning fee…</Busy>
          ))
          .with({ kind: "quoted" }, ({ feeSats, invoiceSats }) => (
            <>
              <p className="text-sm">
                Lightning fee: {formatPrice(feeSats)} (paid to the swap provider). You pay{" "}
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
              <CopyField label="Lightning invoice" value={bolt11} />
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
                Your Lightning payment arrived in your payment wallet. Complete the payment to send
                it to the merchant&apos;s contract.
              </p>
              {complete("Complete payment")}
            </>
          ))
          .with({ kind: "forwarding" }, () => <Busy>Sending the payment to the contract…</Busy>)
          .with({ kind: "forwarded" }, ({ txid }) => (
            <>
              <Busy>Payment sent, confirming…</Busy>
              <p className="font-mono text-xs break-all">{txid}</p>
            </>
          ))
          .with({ kind: "invoice-expired" }, () => (
            <>
              <p className="text-sm">The invoice expired. Nothing was paid.</p>
              {!late && (
                <Button type="button" onClick={onCreate}>
                  New invoice
                </Button>
              )}
            </>
          ))
          .with({ kind: "refused" }, ({ reason }) => (
            <>
              <p className="text-sm text-destructive">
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
                      "This payment already received its coin (or can no longer be paid). The sats from Lightning stay in your payment wallet: send them to your own wallet below."
                  )
                  .with(
                    "claim-soon",
                    () =>
                      "The dispute window of this payment is about to end, so the payment was not completed. The sats stay in your payment wallet: send them to your own wallet below."
                  )
                  .with(
                    "insufficient",
                    () =>
                      `The payment wallet holds less than ${formatPrice(amount)}, so the payment was not completed.`
                  )
                  .exhaustive()}
              </p>
              {reason === "insufficient" && complete("Try again")}
            </>
          ))
          .with({ kind: "failed" }, ({ error }) => (
            <>
              <p className="text-sm text-destructive">{error}</p>
              {/* With funds waiting, "Complete payment" on the wallet card is the retry. */}
              {!late && !fundsWaiting && (
                <Button type="button" variant="outline" onClick={onCreate}>
                  Try again
                </Button>
              )}
            </>
          ))
          .exhaustive()}
      </CardContent>
    </Card>
  );
}
