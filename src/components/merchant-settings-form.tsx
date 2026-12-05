"use client";

import { Controller } from "react-hook-form";

import { SettingsIntegrityBanner } from "@/components/settings-integrity-banner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Skeleton } from "@/components/ui/skeleton";
import {
  useMerchantProfileForm,
  useMerchantSettings,
  useSaveMerchantSettings,
  type ProfileFormValues,
} from "@/hooks/merchant";

/** Display name + payout address. Saves the full settings body (webhook URL carried over). */
export function MerchantSettingsForm() {
  const { query, merchant, current, view } = useMerchantSettings();
  const form = useMerchantProfileForm(current);
  const save = useSaveMerchantSettings();

  if (query.isLoading) return <Skeleton className="h-72 w-full" />;
  if (query.isError) {
    return (
      <Alert action="negative">
        <AlertTitle>Could not load your settings</AlertTitle>
      </Alert>
    );
  }

  const onSubmit = (values: ProfileFormValues) =>
    save.mutate({ ...values, webhookUrl: current?.webhookUrl ?? null });

  return (
    <>
      {(view?.status === "mismatch" || view?.status === "unverified") && (
        <SettingsIntegrityBanner view={view} />
      )}
      {!merchant && (
        <Alert action="muted">
          <AlertTitle>Payout address required</AlertTitle>
          <AlertDescription>
            Add a payout address before accepting payments. Every change is signed with your key.
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Business settings</CardTitle>
          <CardDescription>
            Customers pay straight to your payout address. The gateway never holds your funds.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form id="merchant-settings" onSubmit={form.handleSubmit(onSubmit)}>
            <FieldGroup>
              <Controller
                control={form.control}
                name="displayName"
                render={({ field, fieldState }) => (
                  <Field data-invalid={fieldState.invalid}>
                    <FieldLabel htmlFor="display-name">Display name</FieldLabel>
                    <Input
                      {...field}
                      id="display-name"
                      aria-invalid={fieldState.invalid}
                      placeholder="Acme Coffee"
                      autoComplete="off"
                    />
                    {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                  </Field>
                )}
              />
              <Controller
                control={form.control}
                name="payoutAddress"
                render={({ field, fieldState }) => (
                  <Field data-invalid={fieldState.invalid}>
                    <FieldLabel htmlFor="payout-address">Payout address</FieldLabel>
                    <Input
                      {...field}
                      id="payout-address"
                      aria-invalid={fieldState.invalid}
                      placeholder="tark1…"
                      autoComplete="off"
                      spellCheck={false}
                      className="font-mono text-xs"
                    />
                    <FieldDescription>An Arkade address that you control.</FieldDescription>
                    {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                  </Field>
                )}
              />
            </FieldGroup>
          </form>
        </CardContent>
        <CardFooter>
          <Button type="submit" form="merchant-settings" disabled={save.isPending}>
            {save.isPending ? "Signing…" : "Sign and save"}
          </Button>
        </CardFooter>
      </Card>
    </>
  );
}
