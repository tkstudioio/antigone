"use client";

import { useEffect } from "react";
import { Controller } from "react-hook-form";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useRefundAddressForm, useRegisterBuyer } from "@/hooks/checkout";
import { useOwnArkadeAddress } from "@/hooks/merchant";
import type { OperatorInfo } from "@/lib/ark/operator";

type Props = {
  paymentId: string;
  operator: OperatorInfo;
  /** The refund address of an earlier attempt in this browser, if any. */
  initialRefundAddress: string;
};

/**
 * Step 1: the buyer enters a refund address. Submitting generates the buyer key in this browser,
 * stores it and registers it (signed with that key). Nothing is paid yet.
 */
export function CheckoutRefundStep({ paymentId, operator, initialRefundAddress }: Props) {
  const form = useRefundAddressForm(operator, initialRefundAddress);
  const register = useRegisterBuyer(paymentId);
  const ownAddress = useOwnArkadeAddress().data;

  // A buyer signed in to their own account refunds to that account's wallet: prefill it, unless a
  // previous attempt or the buyer already filled the field.
  useEffect(() => {
    if (ownAddress && form.getValues("refundAddress") === "") {
      form.setValue("refundAddress", ownAddress);
    }
  }, [ownAddress, form]);

  const onSubmit = (values: { refundAddress: string }) =>
    register.mutate({ refundAddress: values.refundAddress.trim() });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Where should a refund go?</CardTitle>
        <CardDescription>
          If the merchant refunds you or a dispute is decided in your favor, the contract can only
          pay this address. Use an Arkade wallet you control.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form id="checkout-refund" onSubmit={form.handleSubmit(onSubmit)}>
          <FieldGroup>
            <Controller
              control={form.control}
              name="refundAddress"
              render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid}>
                  <FieldLabel htmlFor="refund-address">Refund address</FieldLabel>
                  <Input
                    {...field}
                    id="refund-address"
                    aria-invalid={fieldState.invalid}
                    placeholder="tark1…"
                    autoComplete="off"
                    spellCheck={false}
                    className="font-mono text-xs"
                  />
                  <FieldDescription>
                    {ownAddress && field.value === ownAddress
                      ? "Your wallet address, filled in for you. "
                      : ""}
                    A key for this payment is created in this browser; it never leaves it except in
                    the receipt link you will save next.
                  </FieldDescription>
                  {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                </Field>
              )}
            />
          </FieldGroup>
        </form>
      </CardContent>
      <CardFooter>
        <Button type="submit" form="checkout-refund" disabled={register.isPending}>
          {register.isPending ? "Preparing the contract…" : "Continue"}
        </Button>
      </CardFooter>
    </Card>
  );
}
