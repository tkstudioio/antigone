"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Alert,
  AlertDescription,
  Amount,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Skeleton,
  Spinner,
} from "@tkstudio/design-system";
import { Banknote, CircleCheck, Link2Off, ListOrdered, Plus, TriangleAlert, X } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { Controller, useFieldArray, useWatch } from "react-hook-form";

import { CancelPaymentLinkButton } from "@/components/cancel-payment-link-button";
import { ChoiceList, type Choice } from "@/components/common/choice-list";
import { CopyButton } from "@/components/common/copy-button";
import { StatusHero } from "@/components/common/status-hero";
import { StepFooter, Stepper } from "@/components/common/step-wizard";
import { useMerchantKey } from "@/hooks/accounts";
import { useMerchantSettingsQuery } from "@/hooks/merchant";
import { useCurrentRate } from "@/hooks/rates";
import {
  createPaymentBody,
  emptyItem,
  EMPTY_PAYMENT_FORM,
  errorText,
  formItems,
  formItemsTotal,
  isGone,
  isRequestedLink,
  useCreatePayment,
  useCreatePaymentForm,
  useMerchantPayment,
  useMerchantVerification,
  useReceivedCheck,
  wasCancelled,
  type CreatePaymentFormValues,
  type PaymentDto,
  type ReturnUrls,
} from "@/hooks/payments";
import { holdIdleLock } from "@/lib/auth/idle-lock";
import { FIAT_PRICING_ENABLED } from "@/lib/fiat-pricing";
import { pricingCurrency } from "@/lib/merchant/setup";
import { checkSale, createSaleBook, saleSinceMs, type Sale } from "@/lib/paid-check";
import { MAX_PAYMENT_ITEMS, summarizeItems } from "@/lib/payment-items";
import { estimateSats } from "@/lib/rate/current";
import { CURRENCY_SIGNS, formatMoney, parseMoney, type Currency } from "@/lib/rate/money";
import { formatPrice } from "@/lib/utils";

/** How often the open dialog asks whether the customer has paid. */
const LIVE_POLL_MS = 2_500;

/** The contracts already counted as paid while this page lives, and for which sale. */
const saleBook = createSaleBook();

/** What the merchant asks for and when, kept here: the gateway's answers are held against it. */
const startSale = (ask: Sale["ask"]): Sale => ({ ask, startedAtMs: Date.now() });

/** A total of the form: cents of `currency`, or sats. */
const totalText = (value: number, currency: Currency | null) =>
  currency ? formatMoney({ currency, value }) : formatPrice(value);

/** "About N sats" under a price, when there is a rate. It decides nothing. */
function SatsEstimate({ currency, value }: { currency: Currency; value: number }) {
  const sats = estimateSats({ currency, value }, useCurrentRate(currency));
  if (sats === null) return null;
  return <p className="text-sm text-muted-foreground">About {formatPrice(sats)}</p>;
}

/**
 * The created payment, live. While the customer has not paid it shows the QR to scan and what the
 * customer is doing; the moment the payment lands it flips to an unmistakable "Paid" with the
 * way to the payment. "Paid" is this browser's own finding (`checkSale`: the contract verified with the
 * merchant's key for the amount or price the merchant typed, the money read from the network and no older than
 * the sale), never the gateway's word: until then it says it is checking. Once found it stays. The dialog polls the payment for as long as it is open.
 */
function LivePayment({
  sale,
  payment,
  linkMatches,
  onDone,
  onCreateAnother,
}: {
  sale: Sale;
  payment: PaymentDto;
  /** The answered link is the one of the typed order (`isRequestedLink`). */
  linkMatches: boolean;
  /** Closes the dialog. Also on the way to the payment: the page behind keeps its state for the way back. */
  onDone: () => void;
  onCreateAnother: () => void;
}) {
  const live = useMerchantPayment(payment.id, { pollMs: LIVE_POLL_MS });
  const status = live.data?.status ?? payment.status;
  const cancelled = live.data ? wasCancelled(live.data) : false;
  // The merchant's own amount or price: the gateway's is compared with it, never shown.
  const price = "price" in sale.ask ? sale.ask.price : null;
  const amount = "price" in sale.ask ? formatMoney(sale.ask.price) : formatPrice(sale.ask.amount);

  // The QR stands on the counter with nobody touching this device: do not lock over it.
  const expiresAt = live.data?.expiresAt ?? payment.expiresAt;
  useEffect(() => holdIdleLock(Date.parse(expiresAt)), [expiresAt]);

  // The gateway says paid: this browser checks the contract with the merchant's key and looks for the
  // money itself before saying so to a merchant who is about to hand over the goods.
  const [paidAmount, setPaidAmount] = useState<number | null>(null);
  const verification = useMerchantVerification(live.data);
  const verified = verification.status === "verified" ? verification.verified : null;
  const reported = status === "paid" || status === "released";
  const received = useReceivedCheck(verified, saleSinceMs(sale), reported && paidAmount === null);
  const address = verified?.address ?? null;
  const check = checkSale({
    sale,
    created: payment,
    linkMatches,
    gone: isGone(live.error),
    detail: live.data,
    verification: verified
      ? { status: "verified", amount: verified.params.amount, rateCheck: verification.rateCheck }
      : { status: verification.status === "verified" ? "loading" : verification.status },
    received: received.data,
    networkError: received.isError,
    alreadyCounted: address !== null && saleBook.isCounted(address, sale),
  });
  // Latched: locking the account, or a later answer of the gateway, does not undo what was found.
  if (check.kind === "paid" && paidAmount === null) setPaidAmount(check.amount);
  useEffect(() => {
    if (check.kind === "paid" && address !== null) saleBook.count(address, sale);
  }, [check.kind, address, sale]);

  if (paidAmount === null && (check.kind === "checking" || check.kind === "problem")) {
    const problem = check.kind === "problem" ? check.text : null;
    return (
      <div className="flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle className="sr-only">Checking the payment</DialogTitle>
        </DialogHeader>
        <StatusHero
          tone={problem ? "warning" : "muted"}
          icon={problem ? <TriangleAlert /> : <Spinner />}
          title={
            !problem
              ? "Reported paid, checking…"
              : reported
                ? "Reported paid, not confirmed"
                : "Something is wrong with this payment"
          }
          description={
            problem ??
            "Looking for the money on the network. Wait for Paid before you hand over the goods."
          }
          amount={amount}
          actions={
            <Button variant="outline" action="muted" asChild>
              <Link href={`/payments/${payment.id}`} onClick={onDone}>
                View payment
              </Link>
            </Button>
          }
        />
      </div>
    );
  }

  if (paidAmount !== null) {
    return (
      <div className="flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle className="sr-only">Payment received</DialogTitle>
        </DialogHeader>
        <StatusHero
          tone="positive"
          icon={<CircleCheck />}
          title="Paid"
          description="The customer paid. It reaches your wallet automatically."
          amount={price ? amount : formatPrice(paidAmount)}
          actions={
            <>
              <Button asChild>
                <Link href={`/payments/${payment.id}`} onClick={onDone}>
                  View payment
                </Link>
              </Button>
              <Button variant="outline" action="muted" onClick={onCreateAnother}>
                New payment
              </Button>
            </>
          }
        >
          {price && (
            <p className="text-sm text-muted-foreground sm:text-right">{formatPrice(paidAmount)}</p>
          )}
        </StatusHero>
      </div>
    );
  }

  if (status !== "created" && status !== "awaiting_payment") {
    // Cancelled, expired, or moved on (refunded, under review): say so and offer the way on.
    const ended = status === "expired";
    return (
      <div className="flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle className="sr-only">Payment link closed</DialogTitle>
        </DialogHeader>
        <StatusHero
          tone="muted"
          icon={<Link2Off />}
          title={cancelled ? "Link cancelled" : ended ? "Link expired" : "This payment moved on"}
          description={
            ended ? "Nobody can pay this link anymore." : "Open the payment to see what happened."
          }
          amount={amount}
          actions={
            <>
              <Button onClick={onCreateAnother}>New payment</Button>
              {!ended && (
                <Button variant="outline" action="muted" asChild>
                  <Link href={`/payments/${payment.id}`} onClick={onDone}>
                    View payment
                  </Link>
                </Button>
              )}
              <Button variant="ghost" action="muted" onClick={onDone}>
                Done
              </Button>
            </>
          }
        />
      </div>
    );
  }

  const paying = status === "awaiting_payment";
  return (
    <div className="flex flex-col gap-5">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2.5 text-base">
          <Spinner className="size-4 text-muted-foreground" />
          {paying ? "Customer is paying…" : "Waiting for the customer…"}
        </DialogTitle>
      </DialogHeader>
      <div className="flex flex-col items-center gap-4 rounded-lg border border-border bg-muted p-5">
        <Amount>{amount}</Amount>
        {/* Black on white with a quiet zone, so it scans in both themes. */}
        <div className="rounded-md bg-white p-3">
          <QRCodeSVG
            value={payment.checkoutUrl}
            size={208}
            marginSize={1}
            title="QR code of the payment link"
          />
        </div>
        <p className="text-center text-xs text-muted-foreground">
          Let the customer scan it. Opening the link here would make this browser the payer.
        </p>
      </div>
      <InputGroup>
        <InputGroupInput readOnly mono aria-label="Payment link" value={payment.checkoutUrl} />
        <InputGroupAddon>
          <CopyButton value={payment.checkoutUrl} label="Copy link" successText="Link copied" />
        </InputGroupAddon>
      </InputGroup>
      <DialogFooter className="flex-row items-center justify-between sm:justify-between">
        {paying ? <span /> : <CancelPaymentLinkButton id={payment.id} />}
        <Button onClick={onDone}>Done</Button>
      </DialogFooter>
    </div>
  );
}

type PaymentForm = ReturnType<typeof useCreatePaymentForm>;

/**
 * The items of the payment, line by line: name, quantity, unit price. Their total is the amount
 * (shown live under the list). There is always at least one line.
 */
function ItemsEditor({
  form,
  items,
  currency,
}: {
  currency: Currency | null;
  form: PaymentForm;
  items: ReturnType<typeof useFieldArray<CreatePaymentFormValues, "items">>;
}) {
  const values = useWatch({ control: form.control, name: "items" });
  const total = formItemsTotal(values ?? [], currency);
  const unit = currency ? CURRENCY_SIGNS[currency] : "sats";
  const errors = form.formState.errors;
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-3">
        {items.fields.map((row, index) => {
          const rowErrors = errors.items?.[index];
          const message =
            rowErrors?.name?.message ??
            rowErrors?.unitPrice?.message ??
            rowErrors?.quantity?.message;
          return (
            <li key={row.id} className="flex flex-col gap-1">
              <div className="grid grid-cols-[4rem_minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,1fr)_4.5rem_9rem_auto]">
                <Input
                  {...form.register(`items.${index}.name`)}
                  // A line is focused when it is added (the first one when the list opens).
                  autoFocus={index === items.fields.length - 1}
                  placeholder="Item"
                  aria-label={`Item ${index + 1} name`}
                  aria-invalid={Boolean(rowErrors?.name)}
                  autoComplete="off"
                  className="col-span-3 sm:col-span-1"
                />
                <Input
                  {...form.register(`items.${index}.quantity`)}
                  inputMode="numeric"
                  aria-label={`Item ${index + 1} quantity`}
                  aria-invalid={Boolean(rowErrors?.quantity)}
                  autoComplete="off"
                  className="text-center tabular-nums"
                />
                <InputGroup>
                  <InputGroupInput
                    {...form.register(`items.${index}.unitPrice`)}
                    inputMode={currency ? "decimal" : "numeric"}
                    placeholder={currency ? "0.00" : "0"}
                    aria-label={`Item ${index + 1} price in ${currency ?? "sats"}`}
                    aria-invalid={Boolean(rowErrors?.unitPrice)}
                    autoComplete="off"
                    className="tabular-nums"
                  />
                  <InputGroupAddon>{unit}</InputGroupAddon>
                </InputGroup>
                <Button
                  type="button"
                  variant="ghost"
                  action="muted"
                  size="icon"
                  aria-label={`Remove item ${index + 1}`}
                  disabled={items.fields.length === 1}
                  onClick={() => items.remove(index)}
                >
                  <X />
                </Button>
              </div>
              {message && <p className="text-sm text-negative-text">{message}</p>}
            </li>
          );
        })}
      </ul>
      <div className="flex items-center justify-between gap-3">
        <Button
          type="button"
          variant="ghost"
          action="muted"
          size="sm"
          className="-ml-3"
          disabled={items.fields.length >= MAX_PAYMENT_ITEMS}
          onClick={() => items.append(emptyItem())}
        >
          <Plus /> Add item
        </Button>
        <div className="flex flex-col items-end">
          <span className="text-xs text-muted-foreground">Total</span>
          <Amount>{totalText(total, currency)}</Amount>
          {currency && <SatsEstimate currency={currency} value={total} />}
        </div>
      </div>
      {errors.amount?.message && (
        <p className="text-sm text-negative-text">{errors.amount.message}</p>
      )}
    </div>
  );
}

type Step = "kind" | "price" | "title";

const KINDS: Choice<CreatePaymentFormValues["kind"]>[] = [
  {
    value: "total",
    label: "A fixed total",
    hint: "One amount, with what it is for.",
    icon: <Banknote />,
  },
  {
    value: "items",
    label: "A list of items",
    hint: "Name, quantity and price of each. The total adds up by itself.",
    icon: <ListOrdered />,
  },
];

/** Waits for the merchant's default return URLs, which every payment made here is signed with. */
function CounterFlow({ onClose }: { onClose: () => void }) {
  const settings = useMerchantSettingsQuery();
  if (!settings.data) {
    return (
      <div className="flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle>New payment</DialogTitle>
        </DialogHeader>
        {settings.isError ? (
          <Alert action="negative">
            <AlertDescription className="space-y-2">
              <p>Could not load your settings.</p>
              <Button
                type="button"
                variant="outline"
                action="muted"
                size="sm"
                loading={settings.isFetching}
                onClick={() => settings.refetch()}
              >
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        ) : (
          <>
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </>
        )}
      </div>
    );
  }
  const merchant = settings.data.merchant;
  return (
    <CounterWizard
      onClose={onClose}
      currency={pricingCurrency(FIAT_PRICING_ENABLED, merchant?.defaultCurrency)}
      urls={{
        successUrl: merchant?.defaultSuccessUrl ?? null,
        cancelUrl: merchant?.defaultCancelUrl ?? null,
      }}
    />
  );
}

/**
 * The counter flow, one question at a time: a total or a list, the price, what it is for; then the
 * live payment. The link lifetime and the return URLs are the merchant's defaults (Settings).
 */
function CounterWizard({
  onClose,
  urls,
  currency: latestCurrency,
}: {
  onClose: () => void;
  urls: ReturnUrls;
  /** The merchant's now; the form keeps the one it started with. */
  currency: Currency | null;
}) {
  // Taken when the price is started, not on every answer: a change in another tab must not reread
  // typed text in another currency. What is on screen at submit is what is asked.
  const [currency, setCurrency] = useState(latestCurrency);
  const key = useMerchantKey();
  const [created, setCreated] = useState<{
    payment: PaymentDto;
    sale: Sale;
    linkMatches: boolean;
  } | null>(null);
  const [step, setStep] = useState<Step>("kind");
  const form = useCreatePaymentForm(currency);
  const items = useFieldArray({ control: form.control, name: "items" });
  const kind = useWatch({ control: form.control, name: "kind" });
  const create = useCreatePayment();
  const isList = kind === "items";

  function choose(next: CreatePaymentFormValues["kind"]) {
    if (
      next !== kind ||
      latestCurrency !== currency ||
      (next === "items" && items.fields.length === 0)
    ) {
      setCurrency(latestCurrency);
      form.reset({
        ...EMPTY_PAYMENT_FORM,
        kind: next,
        items: next === "items" ? [emptyItem()] : [],
      });
    }
    setStep("price");
  }

  function createAnother() {
    form.reset(EMPTY_PAYMENT_FORM);
    create.reset();
    setStep("kind");
    setCreated(null);
  }

  async function toTitle() {
    if (await form.trigger(isList ? ["items", "amount"] : "amount")) setStep("title");
  }

  async function onSubmit(values: CreatePaymentFormValues) {
    const body = createPaymentBody(values, urls, currency);
    const sale = startSale(body.price ? { price: body.price } : { amount: body.amount });
    const payment = await create.mutateAsync(body).catch(() => null);
    if (payment) {
      const linkMatches = key !== null && isRequestedLink(payment, key.pubkey, body);
      setCreated({ payment, sale, linkMatches });
    }
  }

  if (created) {
    return (
      <LivePayment
        key={created.payment.id}
        sale={created.sale}
        payment={created.payment}
        linkMatches={created.linkMatches}
        onDone={onClose}
        onCreateAnother={createAnother}
      />
    );
  }

  if (step === "kind") {
    return (
      <div className="flex flex-col gap-6">
        <DialogHeader>
          <DialogTitle>New payment</DialogTitle>
          <DialogDescription>How do you want to set the price?</DialogDescription>
        </DialogHeader>
        <ChoiceList options={KINDS} onChoose={choose} />
      </div>
    );
  }

  const stepper = (
    // Clear of the close button.
    <div className="flex pr-8">
      <Stepper
        labels={isList ? ["Type", "Items", "Title"] : ["Type", "Amount", "Reason"]}
        current={step === "price" ? 2 : 3}
        ariaLabel="New payment progress"
      />
    </div>
  );

  if (step === "price") {
    return (
      <form
        key="price"
        noValidate
        className="flex flex-col gap-6"
        onSubmit={(e) => {
          e.preventDefault();
          void toTitle();
        }}
      >
        {stepper}
        <DialogHeader>
          <DialogTitle>{isList ? "What are you selling?" : "How much?"}</DialogTitle>
          <DialogDescription>
            {isList
              ? "The customer sees the list before paying."
              : currency
                ? `The price the customer pays, in ${currency}.`
                : "The amount the customer pays, in sats."}
          </DialogDescription>
        </DialogHeader>
        {isList ? (
          <ItemsEditor form={form} items={items} currency={currency} />
        ) : (
          <Controller
            control={form.control}
            name="amount"
            render={({ field, fieldState }) => (
              <Field invalid={fieldState.invalid}>
                <FieldLabel className="sr-only">Amount</FieldLabel>
                <InputGroup className="h-16 px-4">
                  <InputGroupInput
                    {...field}
                    autoFocus
                    inputMode={currency ? "decimal" : "numeric"}
                    placeholder={currency ? "0.00" : "0"}
                    autoComplete="off"
                    className="text-3xl tabular-nums"
                  />
                  <InputGroupAddon>{currency ? CURRENCY_SIGNS[currency] : "sats"}</InputGroupAddon>
                </InputGroup>
                {currency && (
                  <SatsEstimate currency={currency} value={parseMoney(field.value) ?? 0} />
                )}
                {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
              </Field>
            )}
          />
        )}
        <StepFooter>
          <Button type="button" variant="ghost" action="muted" onClick={() => setStep("kind")}>
            Back
          </Button>
          <Button type="submit">Continue</Button>
        </StepFooter>
      </form>
    );
  }

  const values = form.getValues();
  const total = isList
    ? formItemsTotal(values.items, currency)
    : currency
      ? (parseMoney(values.amount) ?? 0)
      : Number(values.amount);
  return (
    <form
      key="title"
      onSubmit={form.handleSubmit(onSubmit)}
      noValidate
      className="flex flex-col gap-6"
    >
      {stepper}
      <DialogHeader>
        <DialogTitle>What is it for?</DialogTitle>
        <DialogDescription>
          The customer sees it on the payment page and on the receipt.
        </DialogDescription>
      </DialogHeader>
      <div className="flex items-baseline justify-between gap-3 rounded-lg border border-border bg-muted px-4 py-3">
        <span className="text-sm text-muted-foreground">
          {isList
            ? `${items.fields.length} ${items.fields.length === 1 ? "item" : "items"}`
            : "Total"}
        </span>
        <div className="flex flex-col items-end">
          <Amount>{totalText(total, currency)}</Amount>
          {currency && <SatsEstimate currency={currency} value={total} />}
        </div>
      </div>
      <Controller
        control={form.control}
        name="description"
        render={({ field, fieldState }) => (
          <Field invalid={fieldState.invalid}>
            <FieldLabel>{isList ? "Title (optional)" : "Payment reason"}</FieldLabel>
            <Input
              {...field}
              autoFocus
              maxLength={500}
              autoComplete="off"
              placeholder={
                isList ? summarizeItems(formItems(values.items, currency), 60) : "Haircut"
              }
            />
            {fieldState.invalid ? (
              <FieldError errors={[fieldState.error]} />
            ) : (
              isList && <FieldDescription>Left empty, it is the list of items.</FieldDescription>
            )}
          </Field>
        )}
      />
      {create.isError && (
        <Alert action="negative">
          <AlertDescription>
            {errorText(create.error, "Could not create the payment.")}
          </AlertDescription>
        </Alert>
      )}
      <StepFooter>
        <Button
          type="button"
          variant="ghost"
          action="muted"
          disabled={create.isPending}
          onClick={() => {
            create.reset();
            setStep("price");
          }}
        >
          Back
        </Button>
        <Button type="submit" loading={create.isPending}>
          Create payment link
        </Button>
      </StepFooter>
    </form>
  );
}

/**
 * Take a payment at the counter: a short wizard, the QR, and a live "Paid". Only opened once the
 * account is set up (`PaymentsHome`). The content mounts fresh on every open.
 */
export function CreatePaymentDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <CounterFlow onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
