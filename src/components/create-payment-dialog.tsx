"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Alert,
  AlertDescription,
  Amount,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Spinner,
} from "@tkstudio/design-system";
import { ChevronDown, CircleCheck, Link2Off, Plus, X } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { Controller, useFieldArray, useWatch } from "react-hook-form";

import { CancelPaymentLinkButton } from "@/components/cancel-payment-link-button";
import { CopyButton } from "@/components/common/copy-button";
import { StatusHero } from "@/components/common/status-hero";
import { QuickSetupFields } from "@/components/quick-setup";
import { useMerchantSettingsQuery } from "@/hooks/merchant";
import {
  emptyItem,
  emptyPaymentForm,
  errorText,
  formItemsTotal,
  useCreatePayment,
  useCreatePaymentForm,
  useMerchantPayment,
  useQuickSetup,
  wasCancelled,
  type CreatePaymentFormValues,
  type PaymentDto,
} from "@/hooks/payments";
import { LINK_TTL_PRESETS, linkTtlLabel } from "@/lib/payment-link";
import { MAX_PAYMENT_ITEMS } from "@/lib/payment-items";
import { formatPrice } from "@/lib/utils";

/** How often the open dialog asks whether the customer has paid. */
const LIVE_POLL_MS = 2_500;

/** Text inputs bound to one form field each; the dialog's secondary fields share this shape. */
function TextField({
  form,
  name,
  label,
  placeholder,
  inputMode,
}: {
  form: ReturnType<typeof useCreatePaymentForm>;
  name: "description" | "reference" | "successUrl" | "cancelUrl";
  label: string;
  placeholder?: string;
  inputMode?: "url";
}) {
  return (
    <Controller
      control={form.control}
      name={name}
      render={({ field, fieldState }) => (
        <Field invalid={fieldState.invalid}>
          <FieldLabel>{label}</FieldLabel>
          <Input {...field} placeholder={placeholder} inputMode={inputMode} autoComplete="off" />
          {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
        </Field>
      )}
    />
  );
}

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
 * (shown live under the list), so the amount field is gone while there is at least one line;
 * removing the last line brings it back.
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

/** The counter flow: amount first, one button, then the live payment. */
function CounterFlow({ onClose }: { onClose: () => void }) {
  const settings = useMerchantSettingsQuery();
  const setup = useQuickSetup();
  const defaultTtl =
    settings.data?.merchant?.defaultLinkTtlMinutes ??
    settings.data?.gatewayDefaultLinkTtlMinutes ??
    30;
  const [created, setCreated] = useState<PaymentDto | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const form = useCreatePaymentForm(defaultTtl);
  const items = useFieldArray({ control: form.control, name: "items" });
  const hasItems = items.fields.length > 0;
  const create = useCreatePayment();
  // The merchant's default may be outside the presets (set through the API).
  const presets = LINK_TTL_PRESETS.some((p) => p.minutes === defaultTtl)
    ? LINK_TTL_PRESETS
    : [...LINK_TTL_PRESETS, { minutes: defaultTtl, label: linkTtlLabel(defaultTtl) }];

  function createAnother() {
    // Each new payment starts empty, with the merchant's current default lifetime.
    form.reset(emptyPaymentForm(defaultTtl));
    setMoreOpen(false);
    setCreated(null);
  }

  async function onSubmit(values: CreatePaymentFormValues) {
    const payment = await create.mutateAsync(values).catch(() => null);
    if (payment) setCreated(payment);
  }

  if (settings.isPending || setup.settingsLoading) {
    return (
      <div className="flex flex-col gap-4" aria-hidden>
        <DialogHeader>
          <DialogTitle>New payment</DialogTitle>
        </DialogHeader>
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  }

  // No settings yet: the one missing step happens right here, never as an error.
  if (setup.needsSetup) {
    return (
      <div className="flex flex-col gap-6">
        <DialogHeader>
          <DialogTitle>Start accepting payments</DialogTitle>
        </DialogHeader>
        <QuickSetupFields setup={setup} />
        <DialogFooter>
          <Button
            size="lg"
            className="w-full"
            loading={setup.saving}
            disabled={!setup.canSave}
            onClick={() => void setup.submit()}
          >
            Continue
          </Button>
        </DialogFooter>
      </div>
    );
  }

  if (created) {
    return <LivePayment payment={created} onDone={onClose} onCreateAnother={createAnother} />;
  }

  return (
    <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-6">
      <DialogHeader>
        <DialogTitle>New payment</DialogTitle>
      </DialogHeader>
      <FieldGroup>
        {hasItems ? (
          <ItemsEditor form={form} items={items} />
        ) : (
          <>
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
                      aria-label="Amount in sats"
                      className="text-3xl tabular-nums"
                    />
                    <InputGroupAddon>sats</InputGroupAddon>
                  </InputGroup>
                  {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                </Field>
              )}
            />
            <Button
              type="button"
              variant="ghost"
              action="muted"
              size="sm"
              className="-ml-3 self-start"
              onClick={() => items.append(emptyItem())}
            >
              <Plus /> List the items instead
            </Button>
          </>
        )}
        <TextField
          form={form}
          name="description"
          label="What is it for? (optional)"
          placeholder="Payment"
        />
        <Collapsible open={moreOpen} onOpenChange={setMoreOpen}>
          <CollapsibleTrigger asChild>
            <Button type="button" variant="ghost" action="muted" size="sm" className="-ml-3">
              More options <ChevronDown className={moreOpen ? "rotate-180" : undefined} />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="flex flex-col gap-4 pt-2">
              <TextField form={form} name="reference" label="Reference" placeholder="table-7" />
              <Controller
                control={form.control}
                name="linkTtlMinutes"
                render={({ field }) => (
                  <Field>
                    <FieldLabel>Link valid for</FieldLabel>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {presets.map((p) => (
                          <SelectItem key={p.minutes} value={String(p.minutes)}>
                            {p.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FieldDescription>
                      How long the customer can open the link. Once they start paying they have a
                      few minutes to finish.
                    </FieldDescription>
                  </Field>
                )}
              />
              <TextField
                form={form}
                name="successUrl"
                label="After payment, send the customer to"
                placeholder="https://shop.example/thanks"
                inputMode="url"
              />
              <TextField
                form={form}
                name="cancelUrl"
                label="If they go back, send them to"
                placeholder="https://shop.example"
                inputMode="url"
              />
            </div>
          </CollapsibleContent>
        </Collapsible>
      </FieldGroup>
      {create.isError && (
        <Alert action="negative">
          <AlertDescription>
            {errorText(create.error, "Could not create the payment.")}
          </AlertDescription>
        </Alert>
      )}
      <DialogFooter>
        <Button type="submit" size="lg" className="w-full" loading={create.isPending}>
          Create payment link
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * Take a payment at the counter: amount, one button, QR, and a live "Paid". Controlled when the
 * parent passes `open` (the dashboard's first-run card opens it after setting the shop up);
 * otherwise it brings its own "New payment" button. The content mounts fresh on every open.
 */
export function CreatePaymentDialog({
  open: openProp,
  onOpenChange,
  hideTrigger = false,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
}) {
  const [inner, setInner] = useState(false);
  const open = openProp ?? inner;
  const setOpen = (next: boolean) => {
    setInner(next);
    onOpenChange?.(next);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {!hideTrigger && (
        <DialogTrigger asChild>
          <Button>
            <Plus /> New payment
          </Button>
        </DialogTrigger>
      )}
      <DialogContent aria-describedby={undefined}>
        <CounterFlow onClose={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}
