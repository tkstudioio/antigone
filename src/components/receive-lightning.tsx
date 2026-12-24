"use client";

import { match } from "ts-pattern";
import {
  Alert,
  AlertDescription,
  Button,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Muted,
  Spinner,
} from "@tkstudio/design-system";

import { CopyButton } from "@/components/common/copy-button";
import { ReceiveQr } from "@/components/receive-qr";
import { useWalletSwaps, type useCreateLightningInvoice } from "@/hooks/wallet-lightning";
import { LN_MAX_SATS, LN_MIN_SATS } from "@/lib/lightning/config";
import { formatPrice } from "@/lib/utils";
import { shortenAddress } from "@/lib/wallet/activity";

/**
 * The Lightning side of the Receive dialog: an amount, then an invoice for it. The payer pays the
 * Lightning fee on top, so the wallet gets exactly the amount asked. The app-wide session collects
 * the money, so the dialog may be closed.
 */
export function ReceiveLightning({
  amount,
  onAmount,
  invoice,
}: {
  amount: string;
  onAmount: (value: string) => void;
  /** Held by the dialog: switching to another way to receive and back keeps the invoice. */
  invoice: ReturnType<typeof useCreateLightningInvoice>;
}) {
  const swaps = useWalletSwaps();
  const created = invoice.data;

  if (created) {
    const swap = swaps.data?.find((s) => s.id === created.id);
    const status = swap?.direction === "receive" ? swap.status : "waiting";
    const again = (
      <Button
        variant="outline"
        action="muted"
        className="self-stretch"
        onClick={() => invoice.reset()}
      >
        New invoice
      </Button>
    );
    return (
      <div className="flex flex-col items-center gap-4 text-center" aria-live="polite">
        {match(status)
          .with("waiting", () => (
            <>
              <ReceiveQr
                value={`lightning:${created.bolt11}`}
                title="QR code of the Lightning invoice"
              />
              <div className="flex flex-col gap-1">
                <p className="text-sm">
                  The payer pays {formatPrice(created.payerSats)}: {formatPrice(created.sats)} for
                  you and {formatPrice(created.feeSats)} of Lightning fee.
                </p>
                <Muted className="text-xs">
                  Valid until{" "}
                  {new Date(created.expiresAtMs).toLocaleTimeString("en-US", {
                    timeStyle: "short",
                  })}
                  . You can close this window, but keep the app open and unlocked until the money
                  arrives.
                </Muted>
              </div>
              <CopyButton
                showLabel
                value={created.bolt11}
                label="Copy Lightning invoice"
                className="border border-border"
              />
              <Muted className="font-mono text-xs" title={created.bolt11}>
                {shortenAddress(created.bolt11, 18, 10)}
              </Muted>
            </>
          ))
          .with("arriving", "received", () => (
            <p className="flex items-center gap-2 py-6 text-sm">
              <Spinner />
              Paid. Moving {formatPrice(created.sats)} into your wallet…
            </p>
          ))
          .with("expired", () => (
            <>
              <p className="text-sm">The invoice expired. Nobody paid it.</p>
              {again}
            </>
          ))
          .with("missed", () => (
            <>
              <p className="text-sm">
                The payment was not completed in time, so it goes back to the payer. Ask them to pay
                a new invoice.
              </p>
              {again}
            </>
          ))
          .with("stuck", () => (
            <>
              <p className="text-sm text-negative-text">
                {swap?.failure ?? "The payment could not be completed."}
              </p>
              {again}
            </>
          ))
          .exhaustive()}
      </div>
    );
  }

  const sats = Number(amount);
  const inRange = Number.isSafeInteger(sats) && sats >= LN_MIN_SATS && sats <= LN_MAX_SATS;
  const limits = `${LN_MIN_SATS.toLocaleString("en-US")} to ${formatPrice(LN_MAX_SATS)}`;
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (inRange) invoice.mutate(sats);
      }}
    >
      <Field invalid={!!amount && !inRange}>
        <FieldLabel>Amount you receive</FieldLabel>
        <InputGroup>
          <InputGroupInput
            type="number"
            inputMode="numeric"
            placeholder="0"
            value={amount}
            onChange={(e) => onAmount(e.target.value)}
            className="tabular-nums"
          />
          <InputGroupAddon>sats</InputGroupAddon>
        </InputGroup>
        {amount && !inRange ? (
          <FieldError>Over Lightning you can receive {limits}.</FieldError>
        ) : (
          <FieldDescription>
            {limits}. The payer pays a small Lightning fee on top.
          </FieldDescription>
        )}
      </Field>
      {invoice.error && (
        <Alert action="negative">
          <AlertDescription>
            {invoice.error.message || "The invoice could not be created."} You can try again.
          </AlertDescription>
        </Alert>
      )}
      <Button type="submit" size="lg" disabled={!inRange} loading={invoice.isPending}>
        Create invoice
      </Button>
    </form>
  );
}
