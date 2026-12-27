"use client";

import { useState } from "react";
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
  Spinner,
} from "@tkstudio/design-system";
import { Banknote, CircleCheck, Link2Off, ListOrdered, Plus, X } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { Controller, useFieldArray, useWatch } from "react-hook-form";

import { CancelPaymentLinkButton } from "@/components/cancel-payment-link-button";
import { ChoiceList, type Choice } from "@/components/common/choice-list";
import { CopyButton } from "@/components/common/copy-button";
import { StatusHero } from "@/components/common/status-hero";
import { StepFooter, Stepper } from "@/components/common/step-wizard";
import {
  emptyItem,
  EMPTY_PAYMENT_FORM,
  errorText,
  formItems,
  formItemsTotal,
  useCreatePayment,
  useCreatePaymentForm,
  useMerchantPayment,
  wasCancelled,
  type CreatePaymentFormValues,
  type PaymentDto,
} from "@/hooks/payments";
import { MAX_PAYMENT_ITEMS, summarizeItems } from "@/lib/payment-items";
import { formatPrice } from "@/lib/utils";

/** How often the open dialog asks whether the customer has paid. */
const LIVE_POLL_MS = 2_500;

/**
 * The created payment, live. While the customer has not paid it shows the QR to scan and what the
 * customer is doing; the moment the payment lands it flips to an unmistakable "Paid" with the
 * way to the payment. The dialog polls the payment for as long as it is open.
 */
function LivePayment({
  payment,
  onDone,
  onCreateAnother,
}: {
  payment: PaymentDto;
  onDone: () => void;
  onCreateAnother: () => void;
}) {
  const live = useMerchantPayment(payment.id, { pollMs: LIVE_POLL_MS });
  const status = live.data?.status ?? payment.status;
  const cancelled = live.data ? wasCancelled(live.data) : false;
  const amount = formatPrice(payment.amount);

  if (status === "paid" || status === "released") {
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
          amount={amount}
          actions={
            <>
              <Button asChild>
                <Link href={`/payments/${payment.id}`}>View payment</Link>
              </Button>
              <Button variant="outline" action="muted" onClick={onCreateAnother}>
                New payment
              </Button>
            </>
          }
        />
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
                  <Link href={`/payments/${payment.id}`}>View payment</Link>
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
}: {
  form: PaymentForm;
  items: ReturnType<typeof useFieldArray<CreatePaymentFormValues, "items">>;
}) {
  const values = useWatch({ control: form.control, name: "items" });
  const total = formItemsTotal(values ?? []);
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
                    inputMode="numeric"
                    placeholder="0"
                    aria-label={`Item ${index + 1} price in sats`}
                    aria-invalid={Boolean(rowErrors?.unitPrice)}
                    autoComplete="off"
                    className="tabular-nums"
                  />
                  <InputGroupAddon>sats</InputGroupAddon>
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
          <Amount>{formatPrice(total)}</Amount>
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

/**
 * The counter flow, one question at a time: a total or a list, the price, what it is for; then the
 * live payment. The link lifetime and the return URLs are the merchant's defaults (Settings).
 */
function CounterFlow({ onClose }: { onClose: () => void }) {
  const [created, setCreated] = useState<PaymentDto | null>(null);
  const [step, setStep] = useState<Step>("kind");
  const form = useCreatePaymentForm();
  const items = useFieldArray({ control: form.control, name: "items" });
  const kind = useWatch({ control: form.control, name: "kind" });
  const create = useCreatePayment();
  const isList = kind === "items";

  function choose(next: CreatePaymentFormValues["kind"]) {
    if (next !== kind || (next === "items" && items.fields.length === 0)) {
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
    const payment = await create.mutateAsync(values).catch(() => null);
    if (payment) setCreated(payment);
  }

  if (created) {
    return <LivePayment payment={created} onDone={onClose} onCreateAnother={createAnother} />;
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
              : "The amount the customer pays, in sats."}
          </DialogDescription>
        </DialogHeader>
        {isList ? (
          <ItemsEditor form={form} items={items} />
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
                    inputMode="numeric"
                    placeholder="0"
                    autoComplete="off"
                    className="text-3xl tabular-nums"
                  />
                  <InputGroupAddon>sats</InputGroupAddon>
                </InputGroup>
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
        <Amount>
          {formatPrice(isList ? formItemsTotal(values.items) : Number(values.amount))}
        </Amount>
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
              placeholder={isList ? summarizeItems(formItems(values.items), 60) : "Haircut"}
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
