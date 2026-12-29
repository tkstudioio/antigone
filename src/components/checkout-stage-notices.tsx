"use client";

import { Clock, KeyRound, RefreshCw, ShieldAlert, TriangleAlert } from "lucide-react";
import { match } from "ts-pattern";

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Spinner,
} from "@tkstudio/design-system";
import { ReceiptCodeForm } from "@/components/receipt-code-form";
import { MISMATCH_LABELS } from "@/lib/contract/verify";
import { formatPrice, formatSats } from "@/lib/utils";

const reload = () => window.location.reload();

function ReloadButton({ label = "Try again" }: { label?: string }) {
  return (
    <Button type="button" variant="outline" action="muted" size="sm" onClick={reload}>
      <RefreshCw />
      {label}
    </Button>
  );
}

/** The page could not load the payment or its dependencies: always something to do next. */
export function CheckoutLoadError({
  reason,
}: {
  reason: "not-found" | "unreachable" | "cannot-verify";
}) {
  return match(reason)
    .with("not-found", () => (
      <Alert action="negative" icon={<TriangleAlert />}>
        <AlertTitle>Payment not found</AlertTitle>
        <AlertDescription>
          Check the link the merchant gave you, or ask them for a new one.
        </AlertDescription>
      </Alert>
    ))
    .with("unreachable", () => (
      <Alert action="negative" icon={<TriangleAlert />}>
        <AlertTitle>We couldn&apos;t load this payment</AlertTitle>
        <AlertDescription className="space-y-2">
          <p>Check your connection and try again. Do not pay until it loads.</p>
          <ReloadButton />
        </AlertDescription>
      </Alert>
    ))
    .with("cannot-verify", () => (
      <Alert action="negative" icon={<TriangleAlert />}>
        <AlertTitle>We can&apos;t check this payment right now</AlertTitle>
        <AlertDescription className="space-y-2">
          <p>Try again in a moment. Do not pay until the check has passed.</p>
          <ReloadButton />
        </AlertDescription>
      </Alert>
    ))
    .exhaustive();
}

export function CheckoutStorageError() {
  return (
    <Alert action="negative" icon={<TriangleAlert />}>
      <AlertTitle>Open this link in a regular window</AlertTitle>
      <AlertDescription className="space-y-2">
        <p>
          This browser blocks saving your payment (private browsing or strict settings), so nothing
          was started.
        </p>
        <ReloadButton label="Reload" />
      </AlertDescription>
    </Alert>
  );
}

/** One plain headline for everything that failed the safety check; the technical part is folded. */
export function CheckoutBlocked({
  merchant,
  details,
  retry = false,
  lightningUnderWay = false,
}: {
  merchant: string;
  /** The technical reasons, folded away. */
  details: React.ReactNode;
  /** Verification did not finish (rather than failing): reloading can help. */
  retry?: boolean;
  /** A Lightning payment may be on its way: "nothing was paid" cannot be said. */
  lightningUnderWay?: boolean;
}) {
  return (
    <Alert action="negative" icon={<ShieldAlert />}>
      <AlertTitle>Don&apos;t pay — this payment didn&apos;t pass our safety check</AlertTitle>
      <AlertDescription className="space-y-3">
        <p>
          {retry
            ? "The check did not finish, so no payment details are shown."
            : lightningUnderWay
              ? `Do not pay again. If you already paid a Lightning invoice, keep this page open: the money arrives in your payment wallet below, not with ${merchant}.`
              : `Nothing was paid. Ask ${merchant} for a new payment link.`}
        </p>
        {retry && <ReloadButton />}
        <Collapsible>
          <CollapsibleTrigger className="text-sm underline underline-offset-4">
            Technical details
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-2 text-sm">{details}</CollapsibleContent>
        </Collapsible>
      </AlertDescription>
    </Alert>
  );
}

export function MismatchList({ names }: { names: string[] }) {
  return (
    <ul className="list-disc pl-5">
      {names.map((name) => (
        <li key={name}>{MISMATCH_LABELS[name] ?? name}</li>
      ))}
    </ul>
  );
}

export function CheckoutRegisterFailed({
  final,
  note,
  merchant,
  onRetry,
}: {
  /** The exchange rate's own words, in place of the general ones. */
  note: string | null;
  final: boolean;
  merchant: string;
  onRetry: () => void;
}) {
  return final ? (
    <Alert action="negative" icon={<TriangleAlert />}>
      <AlertTitle>
        {note ? "We couldn't start the payment" : "This payment link is no longer valid"}
      </AlertTitle>
      <AlertDescription>
        {note
          ? `${note} Nothing was paid.`
          : `Nothing was paid. Ask ${merchant} for a new payment link.`}
      </AlertDescription>
    </Alert>
  ) : (
    <Alert action="negative" icon={<TriangleAlert />}>
      <AlertTitle>We couldn&apos;t start the payment</AlertTitle>
      <AlertDescription className="space-y-2">
        <p>
          {note ? `${note} Nothing was paid.` : "Nothing was paid."} Try again, or ask {merchant}{" "}
          for a new payment link.
        </p>
        <Button type="button" variant="outline" action="muted" size="sm" onClick={onRetry}>
          <RefreshCw />
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}

export function CheckoutExpired({ merchant }: { merchant: string }) {
  return (
    <Alert action="muted" icon={<Clock />}>
      <AlertTitle>This payment link has expired</AlertTitle>
      <AlertDescription>
        Ask {merchant} for a new payment link. Do not pay this one.
      </AlertDescription>
    </Alert>
  );
}

/**
 * The window ended while a Lightning payment is under way: its panel follows this notice. `payable`: with
 * an invoice that can still be paid, so no new link is needed.
 */
export function CheckoutLightningLate({ payable }: { payable: boolean }) {
  return (
    <Alert action="muted" icon={<Clock />}>
      <AlertTitle>The time to pay has ended</AlertTitle>
      <AlertDescription>
        If you already paid the Lightning invoice, keep this page open and do not pay again.
        {!payable && " If you did not, ask the merchant for a new payment link."}
      </AlertDescription>
    </Alert>
  );
}

/** Preparing / checking: a quiet line with a spinner. */
export function CheckoutWorking({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="status"
      className="flex items-center justify-center gap-3 py-6 text-sm text-muted-foreground"
    >
      <Spinner />
      {children}
    </div>
  );
}

/** The money is there and its price could not be checked: sats are shown, and nothing is held back. */
export function ExchangeRateWarning() {
  return (
    <Alert action="warning" icon={<TriangleAlert />}>
      <AlertTitle>We could not verify the exchange rate of this payment</AlertTitle>
      <AlertDescription>
        Amounts are shown in bitcoin. Everything you can do with your money works as usual.
      </AlertDescription>
    </Alert>
  );
}

/** A contract exists but this device holds no key: the receipt code opens the page. */
export function CheckoutLocked({
  unpaid,
  wrongKey,
  merchant,
  onSubmit,
}: {
  unpaid: boolean;
  wrongKey: boolean;
  merchant: string;
  onSubmit: (input: string) => void;
}) {
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <h2 className="flex items-center gap-2 font-sans-semibold text-base">
          <KeyRound className="size-5 shrink-0 text-muted-foreground" />
          {wrongKey
            ? "That code belongs to a different payment"
            : unpaid
              ? "This payment was started on another device"
              : "Enter your receipt code"}
        </h2>
        <p className="text-sm text-muted-foreground">
          {wrongKey
            ? "Check that you are using the code saved for this payment."
            : unpaid
              ? `Enter its receipt code to continue here, or ask ${merchant} for a new payment link.`
              : "It opens your receipt on this device."}
        </p>
      </div>
      <ReceiptCodeForm onSubmit={onSubmit} />
    </div>
  );
}

export function CheckoutUnderpaid({
  paid,
  amount,
  merchant,
}: {
  paid: number;
  amount: number | null;
  merchant: string;
}) {
  return (
    <Alert action="negative" icon={<TriangleAlert />}>
      <AlertTitle>
        We received {formatPrice(paid)} of {formatSats(amount)}
      </AlertTitle>
      <AlertDescription>
        Do not send the difference: it would not complete this payment. Contact {merchant}, who can
        refund it. Keep your receipt. If you did not send this, ask {merchant} for a new payment
        link.
      </AlertDescription>
    </Alert>
  );
}

/** This browser sees the money; the gateway has not counted it yet (its first minutes). */
export function CheckoutArriving({ paid }: { paid: number }) {
  return (
    <Alert action="muted" icon={<Spinner />}>
      <AlertTitle>{formatPrice(paid)} received, confirming…</AlertTitle>
      <AlertDescription>
        Your payment reached the network. This page updates by itself in a moment; do not pay again.
      </AlertDescription>
    </Alert>
  );
}

/** Reported unpaid, but the money was there and moved on. */
export function CheckoutAlreadyPaid({ merchant }: { merchant: string }) {
  return (
    <Alert action="warning" icon={<TriangleAlert />}>
      <AlertTitle>This payment was already paid</AlertTitle>
      <AlertDescription>
        Do not pay again. The network shows that your money arrived and has moved on since: it was
        paid out, or sent back to you. If this page does not catch up, contact {merchant}.
      </AlertDescription>
    </Alert>
  );
}

/** The gateway shows another contract than the one this browser verified, or none. */
export function CheckoutSwapped({ merchant }: { merchant: string }) {
  return (
    <Alert action="negative" icon={<ShieldAlert />}>
      <AlertTitle>Don&apos;t pay: these are not the payment details you started with</AlertTitle>
      <AlertDescription>
        This browser keeps the payment it checked when you started, and what Antigone Pay shows now
        is different. If you already paid, your money is in the first one: what you can do with it
        is below. If you did not, ask {merchant} for a new payment link.
      </AlertDescription>
    </Alert>
  );
}

/** The gateway shows another order than the one the link was made for, or a record that was changed. */
export function CheckoutAltered({ merchant }: { merchant: string }) {
  return (
    <Alert action="negative" icon={<ShieldAlert />}>
      <AlertTitle>Don&apos;t pay: this is not the order your link was made for</AlertTitle>
      <AlertDescription>
        The merchant, the amount or the order changed after the link was created, or part of the
        link is missing. Open the full link again as you received it. If you still see this, ask{" "}
        {merchant} for a new payment link, over a channel you already know.
      </AlertDescription>
    </Alert>
  );
}

/** The link lost its last part, which opens the order and says what it must be: nothing can be paid. */
export function CheckoutIncomplete({ merchant }: { merchant: string }) {
  return (
    <Alert action="warning" icon={<ShieldAlert />}>
      <AlertTitle>This link is incomplete</AlertTitle>
      <AlertDescription>
        Its last part is missing, so the order cannot be checked and nothing can be paid here. Ask{" "}
        {merchant} for the full payment link, or open the original one again.
      </AlertDescription>
    </Alert>
  );
}

/** The whole amount arrived, but in a form that does not count as paid (yet). */
export function CheckoutUnconfirmed({ paid, merchant }: { paid: number; merchant: string }) {
  return (
    <Alert action="warning" icon={<Clock />}>
      <AlertTitle>{formatPrice(paid)} arrived, but we can&apos;t confirm it yet</AlertTitle>
      <AlertDescription>
        Do not pay again. This can take up to a day, and this page updates by itself. If nothing
        changes, contact {merchant}. Keep your receipt. If you did not send this, ask {merchant} for
        a new payment link.
      </AlertDescription>
    </Alert>
  );
}
