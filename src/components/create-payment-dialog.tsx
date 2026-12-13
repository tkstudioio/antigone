"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronDown, CopyIcon, Plus, TriangleAlert } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { Controller } from "react-hook-form";
import { toast } from "react-toastify";

import { CancelPaymentLinkButton } from "@/components/cancel-payment-link-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
  name: "amount" | "description" | "reference" | "successUrl" | "cancelUrl";
  label: string;
  placeholder?: string;
  description?: string;
  inputMode?: "numeric" | "url";
}) {
  const id = `new-payment-${name}`;
  return (
    <Controller
      control={form.control}
      name={name}
      render={({ field, fieldState }) => (
        <Field data-invalid={fieldState.invalid}>
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          <Input
            {...field}
            id={id}
            aria-invalid={fieldState.invalid}
            placeholder={placeholder}
            inputMode={inputMode}
            autoComplete="off"
          />
          {description && <FieldDescription>{description}</FieldDescription>}
          {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
        </Field>
      )}
    />
  );
}

/** The created payment: the link as a QR for the customer to scan at the counter. */
function CreatedPayment({ payment, onDone }: { payment: PaymentDto; onDone: () => void }) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(payment.checkoutUrl);
      toast.success("Link copied");
    } catch {
      toast.error("Failed to copy the link");
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{formatPrice(payment.amount)}</DialogTitle>
        <DialogDescription>
          Link valid until {new Date(payment.expiresAt).toLocaleString("en-US")}.
        </DialogDescription>
      </DialogHeader>
      <div className="flex justify-center rounded-md bg-white p-4">
        <QRCodeSVG value={payment.checkoutUrl} size={224} marginSize={1} />
      </div>
      <Alert action="negative">
        <TriangleAlert />
        <AlertTitle>Let the customer scan it</AlertTitle>
        <AlertDescription>
          Do not open it on this device: it would make this browser the payer.
        </AlertDescription>
      </Alert>
      <InputGroup>
        <InputGroupInput
          readOnly
          aria-label="Payment link"
          value={payment.checkoutUrl}
          className="font-mono text-xs"
        />
        <InputGroupButton onClick={copy} aria-label="Copy link">
          <CopyIcon />
        </InputGroupButton>
      </InputGroup>
      <DialogFooter className="gap-2 sm:justify-between">
        <CancelPaymentLinkButton id={payment.id} onCancelled={onDone} />
        <div className="flex gap-2">
          <Button variant="outline" asChild>
            <Link href={`/payments/${payment.id}`}>Payment details</Link>
          </Button>
          <Button onClick={onDone}>Done</Button>
        </div>
      </DialogFooter>
    </>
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

  function onOpenChange(next: boolean) {
    setOpen(next);
    setCreated(null);
    // Each new payment starts empty, with the merchant's current default lifetime.
    if (next) {
      form.reset({
        amount: "",
        description: "",
        reference: "",
        linkTtlMinutes: String(defaultTtl),
        successUrl: "",
        cancelUrl: "",
      });
    }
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
          <CreatedPayment payment={created} onDone={() => onOpenChange(false)} />
        ) : (
          <form onSubmit={form.handleSubmit(onSubmit)}>
            <DialogHeader>
              <DialogTitle>New payment</DialogTitle>
              <DialogDescription>
                The customer scans the link and pays from their phone.
              </DialogDescription>
            </DialogHeader>
            <FieldGroup className="py-4">
              <TextField
                form={form}
                name="amount"
                label="Amount (sats)"
                placeholder="21000"
                inputMode="numeric"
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
                    <FieldLabel htmlFor="new-payment-ttl">Link lifetime</FieldLabel>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger id="new-payment-ttl" className="w-full">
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
                  <Button type="button" variant="ghost" size="sm" className="px-0">
                    Return URLs (optional) <ChevronDown />
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent className="flex flex-col gap-4 pt-2">
                  <TextField
                    form={form}
                    name="successUrl"
                    label="After payment"
                    placeholder="https://shop.example/thanks"
                    inputMode="url"
                  />
                  <TextField
                    form={form}
                    name="cancelUrl"
                    label="Back link"
                    placeholder="https://shop.example"
                    inputMode="url"
                  />
                </CollapsibleContent>
              </Collapsible>
            </FieldGroup>
            <DialogFooter>
              <Button type="submit" disabled={create.isPending}>
                {create.isPending ? "Signing…" : "Sign and create"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
