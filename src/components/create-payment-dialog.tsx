"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Amount,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Dialog,
  DialogContent,
  DialogDescription,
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
} from "@tkstudio/design-system";
import { ChevronDown, Plus, TriangleAlert } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { Controller } from "react-hook-form";

import { CancelPaymentLinkButton } from "@/components/cancel-payment-link-button";
import { CopyButton } from "@/components/common/copy-button";
import { formatDateTime } from "@/components/common/format";
import { useMerchantSettingsQuery } from "@/hooks/merchant";
import {
  useCreatePayment,
  useCreatePaymentForm,
  type CreatePaymentFormValues,
  type PaymentDto,
} from "@/hooks/payments";
import { LINK_TTL_PRESETS, linkTtlLabel } from "@/lib/payment-link";
import { formatPrice } from "@/lib/utils";

/** Text inputs bound to one form field each; the dialog's fields share this shape. */
function TextField({
  form,
  name,
  label,
  placeholder,
  description,
  inputMode,
}: {
  form: ReturnType<typeof useCreatePaymentForm>;
  name: "description" | "reference" | "successUrl" | "cancelUrl";
  label: string;
  placeholder?: string;
  description?: string;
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
          {description && <FieldDescription>{description}</FieldDescription>}
          {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
        </Field>
      )}
    />
  );
}

/** The created payment: the link as a QR for the customer to scan at the counter. */
function CreatedPayment({
  payment,
  onDone,
  onCreateAnother,
}: {
  payment: PaymentDto;
  onDone: () => void;
  onCreateAnother: () => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Payment link ready</DialogTitle>
        <DialogDescription>
          Valid until {formatDateTime(payment.expiresAt)}. The customer scans it and pays from their
          phone.
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col items-center gap-3 rounded-lg border border-border bg-muted p-4">
        <Amount>{formatPrice(payment.amount)}</Amount>
        <div className="rounded-md bg-white p-3">
          <QRCodeSVG value={payment.checkoutUrl} size={208} marginSize={1} />
        </div>
      </div>
      <Alert action="warning" icon={<TriangleAlert />}>
        <AlertTitle>Let the customer scan it</AlertTitle>
        <AlertDescription>
          Do not open the link on this device: it would make this browser the payer.
        </AlertDescription>
      </Alert>
      <InputGroup>
        <InputGroupInput readOnly mono aria-label="Payment link" value={payment.checkoutUrl} />
        <InputGroupAddon>
          <CopyButton value={payment.checkoutUrl} label="Copy link" successText="Link copied" />
        </InputGroupAddon>
      </InputGroup>
      <DialogFooter className="flex-col gap-3 sm:flex-row sm:justify-between">
        <CancelPaymentLinkButton id={payment.id} onCancelled={onDone} />
        <div className="flex flex-col-reverse gap-2 sm:flex-row [&>*]:w-full sm:[&>*]:w-auto">
          <Button variant="outline" action="muted" onClick={onCreateAnother}>
            Create another
          </Button>
          <Button variant="outline" action="muted" asChild>
            <Link href={`/payments/${payment.id}`}>Payment details</Link>
          </Button>
          <Button onClick={onDone}>Done</Button>
        </div>
      </DialogFooter>
    </div>
  );
}

/** Create a payment from the dashboard (taking a payment at the counter) and show its link. */
export function CreatePaymentDialog() {
  const settings = useMerchantSettingsQuery();
  const defaultTtl =
    settings.data?.merchant?.defaultLinkTtlMinutes ??
    settings.data?.gatewayDefaultLinkTtlMinutes ??
    30;
  const [open, setOpen] = useState(false);
  const [created, setCreated] = useState<PaymentDto | null>(null);
  const form = useCreatePaymentForm(defaultTtl);
  const create = useCreatePayment();
  // The merchant's default may be outside the presets (set through the API).
  const presets = LINK_TTL_PRESETS.some((p) => p.minutes === defaultTtl)
    ? LINK_TTL_PRESETS
    : [...LINK_TTL_PRESETS, { minutes: defaultTtl, label: linkTtlLabel(defaultTtl) }];

  function resetForm() {
    // Each new payment starts empty, with the merchant's current default lifetime.
    form.reset({
      amount: "",
      description: "",
      reference: "",
      linkTtlMinutes: String(defaultTtl),
      successUrl: "",
      cancelUrl: "",
    });
  }

  function onOpenChange(next: boolean) {
    setOpen(next);
    setCreated(null);
    if (next) resetForm();
  }

  function createAnother() {
    setCreated(null);
    resetForm();
  }

  async function onSubmit(values: CreatePaymentFormValues) {
    const payment = await create.mutateAsync(values).catch(() => null);
    if (payment) setCreated(payment);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button>
          <Plus /> New payment
        </Button>
      </DialogTrigger>
      <DialogContent>
        {created ? (
          <CreatedPayment
            payment={created}
            onDone={() => onOpenChange(false)}
            onCreateAnother={createAnother}
          />
        ) : (
          <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-6">
            <DialogHeader>
              <DialogTitle>New payment</DialogTitle>
              <DialogDescription>
                The customer scans the link and pays from their phone.
              </DialogDescription>
            </DialogHeader>
            <FieldGroup>
              <Controller
                control={form.control}
                name="amount"
                render={({ field, fieldState }) => (
                  <Field invalid={fieldState.invalid}>
                    <FieldLabel>Amount</FieldLabel>
                    <InputGroup>
                      <InputGroupInput
                        {...field}
                        inputMode="numeric"
                        placeholder="21000"
                        autoComplete="off"
                        className="tabular-nums"
                      />
                      <InputGroupAddon>sats</InputGroupAddon>
                    </InputGroup>
                    {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                  </Field>
                )}
              />
              <TextField
                form={form}
                name="description"
                label="Description"
                placeholder="Two coffees"
              />
              <TextField
                form={form}
                name="reference"
                label="Reference (optional)"
                placeholder="table-7"
              />
              <Controller
                control={form.control}
                name="linkTtlMinutes"
                render={({ field }) => (
                  <Field>
                    <FieldLabel>Link lifetime</FieldLabel>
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
                      How long the link can be opened. Once the customer starts paying they have a
                      few minutes to pay.
                    </FieldDescription>
                  </Field>
                )}
              />
              <Collapsible>
                <CollapsibleTrigger asChild>
                  <Button type="button" variant="ghost" action="muted" size="sm" className="-ml-3">
                    Advanced: return URLs <ChevronDown />
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div className="flex flex-col gap-4 pt-2">
                    <TextField
                      form={form}
                      name="successUrl"
                      label="After payment (optional)"
                      placeholder="https://shop.example/thanks"
                      inputMode="url"
                    />
                    <TextField
                      form={form}
                      name="cancelUrl"
                      label="Back link (optional)"
                      placeholder="https://shop.example"
                      inputMode="url"
                    />
                  </div>
                </CollapsibleContent>
              </Collapsible>
            </FieldGroup>
            <DialogFooter className="flex-col-reverse sm:flex-row">
              <Button type="submit" loading={create.isPending}>
                Sign and create
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
