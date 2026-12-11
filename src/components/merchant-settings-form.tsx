"use client";

import { useEffect } from "react";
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
  useOwnArkadeAddress,
  useSaveMerchantSettings,
  type ProfileFormValues,
} from "@/hooks/merchant";
import { SETTINGS_FIELD_LABELS } from "@/lib/merchant/settings";

/** Display name + payout address: the whole signed settings body. */
export function MerchantSettingsForm() {
  const { query, merchant, settings: view } = useMerchantSettings();
  const form = useMerchantProfileForm(view?.prefill ?? null);
  const save = useSaveMerchantSettings();
  const ownAddress = useOwnArkadeAddress();
  // Signing cannot work (locked) or would sign for the wrong identity.
  const blocked = view?.status === "locked" || view?.status === "identity-mismatch";

  // First payout address: suggest the Arkade address of the logged-in key. Only when there is no
  // stored merchant, and never over a value the merchant already typed.
  const suggestion = ownAddress.data;
  useEffect(() => {
    if (!query.isSuccess || merchant || !suggestion) return;
    if (form.getValues("payoutAddress") === "") form.setValue("payoutAddress", suggestion);
  }, [query.isSuccess, merchant, suggestion, form]);

  if (query.isLoading) return <Skeleton className="h-72 w-full" />;
  if (query.isError) {
    return (
      <Alert action="negative">
        <AlertTitle>Could not load your settings</AlertTitle>
      </Alert>
    );
  }

  const onSubmit = (values: ProfileFormValues) => save.mutate(values);

  return (
    <>
      <SettingsIntegrityBanner view={view} labels={SETTINGS_FIELD_LABELS} />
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
          <Button type="submit" form="merchant-settings" disabled={save.isPending || blocked}>
            {save.isPending ? "Signing…" : "Sign and save"}
          </Button>
        </CardFooter>
      </Card>
    </>
  );
}
