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
  useAdminSettings,
  useFeeForm,
  useSaveAdminSettings,
  type FeeFormOutput,
} from "@/hooks/admin";
import { FEE_FIELD_LABELS } from "@/lib/fee-address";

/** Basis points as a percentage: 250 -> "2.5%". Integer math only until the final label. */
function formatFeePercent(feeBps: number): string {
  return `${(feeBps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
}

/** Fee percentage + fee address: the whole signed admin settings body. */
export function AdminSettingsForm() {
  const { query, view } = useAdminSettings();
  const form = useFeeForm(view?.prefill ?? null);
  const save = useSaveAdminSettings();
  // Signing cannot work (locked) or would sign for the wrong identity.
  const blocked = view?.status === "locked" || view?.status === "identity-mismatch";

  if (query.isLoading) return <Skeleton className="h-72 w-full" />;
  if (query.isError) {
    return (
      <Alert action="negative">
        <AlertTitle>Could not load the gateway settings</AlertTitle>
      </Alert>
    );
  }

  const onSubmit = (values: FeeFormOutput) => save.mutate(values);

  return (
    <>
      <SettingsIntegrityBanner view={view} labels={FEE_FIELD_LABELS} />
      {view?.status === "none" && (
        <Alert action="muted">
          <AlertTitle>Gateway not configured</AlertTitle>
          <AlertDescription>
            Payments cannot be created until you sign a fee percentage and a fee address.
          </AlertDescription>
        </Alert>
      )}
      {view?.prefill && (
        <Card>
          <CardHeader>
            <CardTitle>Current fee</CardTitle>
            <CardDescription>Verified against your own key in this browser.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1">
            <p className="text-2xl font-semibold">
              {formatFeePercent(view.prefill.feeBps)}{" "}
              <span className="text-muted-foreground text-sm font-normal">
                ({view.prefill.feeBps.toLocaleString("en-US")} bps)
              </span>
            </p>
            <p className="font-mono text-xs break-all">{view.prefill.feeAddress}</p>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Gateway fee</CardTitle>
          <CardDescription>
            Every payment contract pays this share to the fee address. Buyers verify that the
            address was signed by your key, so the server cannot swap it.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form id="admin-settings" onSubmit={form.handleSubmit(onSubmit)}>
            <FieldGroup>
              <Controller
                control={form.control}
                name="feeBps"
                render={({ field, fieldState }) => (
                  <Field data-invalid={fieldState.invalid}>
                    <FieldLabel htmlFor="fee-bps">Fee (basis points)</FieldLabel>
                    <Input
                      {...field}
                      id="fee-bps"
                      inputMode="numeric"
                      aria-invalid={fieldState.invalid}
                      placeholder="100"
                      autoComplete="off"
                    />
                    <FieldDescription>
                      A whole number from 0 to 1,000. 100 basis points is 1%.
                    </FieldDescription>
                    {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                  </Field>
                )}
              />
              <Controller
                control={form.control}
                name="feeAddress"
                render={({ field, fieldState }) => (
                  <Field data-invalid={fieldState.invalid}>
                    <FieldLabel htmlFor="fee-address">Fee address</FieldLabel>
                    <Input
                      {...field}
                      id="fee-address"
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
          <Button type="submit" form="admin-settings" disabled={save.isPending || blocked}>
            {save.isPending ? "Signing…" : "Sign and save"}
          </Button>
        </CardFooter>
      </Card>
    </>
  );
}
