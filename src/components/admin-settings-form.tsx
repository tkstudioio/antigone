"use client";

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
  const typedBps = form.watch("feeBps");
  // Signing cannot work (locked) or would sign for the wrong identity.
  const blocked = view?.status === "locked" || view?.status === "identity-mismatch";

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
  const bps = typedBps.trim() !== "" && /^\d+$/.test(typedBps.trim()) ? Number(typedBps) : null;

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <SettingsIntegrityBanner view={view} labels={FEE_FIELD_LABELS} />
      {view?.status === "none" && (
        <Alert action="warning">
          <AlertTitle>Gateway not configured</AlertTitle>
          <AlertDescription>
            Payments cannot be created until you sign a fee percentage and a fee address.
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Gateway fee</CardTitle>
          <CardDescription>
            Every payment contract pays this share to the fee address. Buyers verify that the
            address was signed by your key, so the server cannot swap it. A change applies to new
            payments only.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form id="admin-settings" onSubmit={form.handleSubmit(onSubmit)}>
            <FieldGroup>
              <Controller
                control={form.control}
                name="feeBps"
                render={({ field, fieldState }) => (
                  <Field invalid={fieldState.invalid}>
                    <FieldLabel>Fee (basis points)</FieldLabel>
                    <InputGroup>
                      <InputGroupInput
                        {...field}
                        inputMode="numeric"
                        placeholder="100"
                        autoComplete="off"
                        className="tabular-nums"
                      />
                      <InputGroupAddon>
                        <span aria-live="polite">
                          {bps !== null && bps <= 1000 ? `= ${formatFeePercent(bps)}` : "bps"}
                        </span>
                      </InputGroupAddon>
                    </InputGroup>
                    <FieldDescription>
                      A whole number from 0 to 1,000. 100 basis points is 1%.
                    </FieldDescription>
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
                    <FieldDescription>An Arkade address that you control.</FieldDescription>
                    <FieldError errors={[fieldState.error]} />
                  </Field>
                )}
              />
            </FieldGroup>
          </form>
        </CardContent>
        <CardFooter className="justify-end">
          <Button type="submit" form="admin-settings" loading={save.isPending} disabled={blocked}>
            Sign and save
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}
