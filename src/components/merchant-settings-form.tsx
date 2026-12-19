"use client";

import { useEffect } from "react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  Input,
  Skeleton,
} from "@tkstudio/design-system";
import { Controller } from "react-hook-form";

import { SettingsIntegrityBanner } from "@/components/settings-integrity-banner";
import {
  useMerchantProfileForm,
  useMerchantSettings,
  useOwnArkadeAddress,
  useSaveMerchantSettings,
  type ProfileFormValues,
} from "@/hooks/merchant";
import { SETTINGS_FIELD_LABELS } from "@/lib/merchant/settings";
import useProfileStore from "@/stores/profile";

/** Display name + payout address: the whole signed settings body. */
export function MerchantSettingsForm() {
  const { query, merchant, settings: view } = useMerchantSettings();
  const form = useMerchantProfileForm(view?.prefill ?? null);
  const save = useSaveMerchantSettings();
  const ownAddress = useOwnArkadeAddress();
  // Signing cannot work (locked) or would sign for the wrong identity.
  const username = useProfileStore((s) => s.account?.username);
  const blocked = view?.status === "locked" || view?.status === "identity-mismatch";

  // First setup: the display name is the account's username and the payout address is the wallet
  // of the logged-in key, so saving is one click. Only when there is no stored merchant, and never
  // over a value the merchant already typed.
  const suggestion = ownAddress.data;
  useEffect(() => {
    if (!query.isSuccess || merchant) return;
    if (suggestion && form.getValues("payoutAddress") === "") {
      form.setValue("payoutAddress", suggestion);
    }
    if (username && form.getValues("displayName") === "") form.setValue("displayName", username);
  }, [query.isSuccess, merchant, suggestion, username, form]);

  if (query.isLoading) return <Skeleton className="h-72 w-full" />;
  if (query.isError) {
    return (
      <Alert action="negative">
        <AlertTitle>Could not load your settings</AlertTitle>
        <AlertDescription>Check your connection and reload the page.</AlertDescription>
      </Alert>
    );
  }

  const onSubmit = (values: ProfileFormValues) => save.mutate(values);

  return (
    <>
      <SettingsIntegrityBanner view={view} labels={SETTINGS_FIELD_LABELS} />
      {!merchant && (
        <Alert action="warning">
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
          <form id="merchant-settings" noValidate onSubmit={form.handleSubmit(onSubmit)}>
            <FieldGroup>
              <Controller
                control={form.control}
                name="displayName"
                render={({ field, fieldState }) => (
                  <Field invalid={fieldState.invalid}>
                    <FieldLabel>Display name</FieldLabel>
                    <Input {...field} placeholder="Acme Coffee" autoComplete="off" />
                    <FieldDescription>Shown to customers on the payment page.</FieldDescription>
                    {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                  </Field>
                )}
              />
              <Controller
                control={form.control}
                name="payoutAddress"
                render={({ field, fieldState }) => (
                  <Field invalid={fieldState.invalid}>
                    <FieldLabel>Payout address</FieldLabel>
                    <Input
                      {...field}
                      mono
                      placeholder="tark1…"
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <FieldDescription>
                      Your wallet&apos;s Arkade address by default, so payouts land in the wallet
                      you can spend from. Change it only to pay out somewhere else.
                    </FieldDescription>
                    {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                  </Field>
                )}
              />
            </FieldGroup>
          </form>
        </CardContent>
        <CardFooter className="justify-end gap-4">
          {blocked && (
            <p className="mr-auto text-xs text-muted-foreground">
              {view?.status === "locked"
                ? "Unlock your key to sign changes."
                : "Signing is off: this session is for another account."}
            </p>
          )}
          <Button
            type="submit"
            form="merchant-settings"
            loading={save.isPending}
            disabled={blocked}
          >
            Sign and save
          </Button>
        </CardFooter>
      </Card>
    </>
  );
}
