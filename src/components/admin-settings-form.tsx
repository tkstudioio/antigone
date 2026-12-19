"use client";

import { useEffect } from "react";
import { Controller } from "react-hook-form";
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
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Skeleton,
} from "@tkstudio/design-system";

import { SettingsIntegrityBanner } from "@/components/settings-integrity-banner";
import {
  useAdminSettings,
  useFeeForm,
  useSaveAdminSettings,
  type FeeFormOutput,
} from "@/hooks/admin";
import { useOwnArkadeAddress } from "@/hooks/merchant";
import { FEE_FIELD_LABELS } from "@/lib/fee-address";

/** Fee percentage + fee address: the whole signed admin settings body. */
export function AdminSettingsForm() {
  const { query, view } = useAdminSettings();
  const form = useFeeForm(view?.prefill ?? null);
  const save = useSaveAdminSettings();
  const ownAddress = useOwnArkadeAddress();
  // Signing cannot work (locked) or would sign for the wrong identity.
  const blocked = view?.status === "locked" || view?.status === "identity-mismatch";

  // First setup: the fee goes to the admin's own wallet unless another address is typed.
  const suggestion = ownAddress.data;
  useEffect(() => {
    if (!query.isSuccess || view?.status !== "none") return;
    if (suggestion && form.getValues("feeAddress") === "") form.setValue("feeAddress", suggestion);
  }, [query.isSuccess, view?.status, suggestion, form]);

  if (query.isLoading) return <Skeleton className="h-96 w-full max-w-2xl" />;
  if (query.isError) {
    return (
      <Alert action="negative" className="max-w-2xl">
        <AlertTitle>Could not load the gateway settings</AlertTitle>
        <AlertDescription>Reload the page to try again.</AlertDescription>
      </Alert>
    );
  }

  const onSubmit = (values: FeeFormOutput) => save.mutate(values);
  const submit = form.handleSubmit(onSubmit);

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <SettingsIntegrityBanner
        view={view}
        labels={FEE_FIELD_LABELS}
        action={{ label: "Save to confirm", onClick: () => void submit(), loading: save.isPending }}
      />
      <Card>
        <CardHeader>
          <CardTitle>Gateway fee</CardTitle>
          <CardDescription>
            The share of every payment paid to the fee address. Changes apply to new payments only.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form id="admin-settings" noValidate onSubmit={submit}>
            <FieldGroup>
              <Controller
                control={form.control}
                name="feePercent"
                render={({ field, fieldState }) => (
                  <Field invalid={fieldState.invalid}>
                    <FieldLabel>Fee</FieldLabel>
                    <InputGroup>
                      <InputGroupInput
                        {...field}
                        inputMode="decimal"
                        placeholder="1"
                        autoComplete="off"
                        className="tabular-nums"
                      />
                      <InputGroupAddon>%</InputGroupAddon>
                    </InputGroup>
                    <FieldDescription>Between 0 and 10, for example 1 or 2.5.</FieldDescription>
                    <FieldError errors={[fieldState.error]} />
                  </Field>
                )}
              />
              <Controller
                control={form.control}
                name="feeAddress"
                render={({ field, fieldState }) => (
                  <Field invalid={fieldState.invalid}>
                    <FieldLabel>Fee address</FieldLabel>
                    <Input
                      {...field}
                      mono
                      placeholder="tark1…"
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <FieldDescription>
                      Your wallet by default. Buyers check that you signed it.
                    </FieldDescription>
                    <FieldError errors={[fieldState.error]} />
                  </Field>
                )}
              />
            </FieldGroup>
          </form>
        </CardContent>
        <CardFooter className="items-center justify-end gap-4">
          {blocked && (
            <p className="mr-auto text-xs text-muted-foreground">
              {view?.status === "locked"
                ? "Unlock your key to save changes."
                : "This browser is signed in to another account."}
            </p>
          )}
          <Button type="submit" form="admin-settings" loading={save.isPending} disabled={blocked}>
            Save
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}
