"use client";

import { Button, Field, FieldError, FieldLabel, Input, RadioGroup } from "@tkstudio/design-system";
import { Controller } from "react-hook-form";

import { RadioChoice } from "@/components/common/radio-choice";
import type { useMerchantProfileForm, useOwnArkadeAddress } from "@/hooks/merchant";
import { cn } from "@/lib/utils";

export type PayoutMode = "wallet" | "other";

const shortAddress = (a: string) => (a.length > 24 ? `${a.slice(0, 12)}…${a.slice(-8)}` : a);

/**
 * Where payments go: this account's own wallet (the address derived in this browser) or another
 * Arkade address. Shared by the account setup and the Settings page.
 */
export function PayoutAddressField({
  form,
  mode,
  onModeChange,
  ownAddress,
  hideLabel = false,
  hideAddressError = false,
}: {
  form: ReturnType<typeof useMerchantProfileForm>;
  mode: PayoutMode;
  onModeChange: (mode: PayoutMode) => void;
  ownAddress: ReturnType<typeof useOwnArkadeAddress>;
  /** The setup asks the question in its title. */
  hideLabel?: boolean;
  /** The setup says it next to the button it disables. */
  hideAddressError?: boolean;
}) {
  const own = ownAddress.data;
  return (
    <Controller
      control={form.control}
      name="payoutAddress"
      render={({ field, fieldState }) => (
        <Field invalid={fieldState.invalid}>
          <FieldLabel className={cn(hideLabel && "sr-only")}>Where payments go</FieldLabel>
          <RadioGroup value={mode} onValueChange={(next) => onModeChange(next as PayoutMode)}>
            <RadioChoice
              value="wallet"
              title="Into your Antigone wallet"
              badge="Recommended"
              hint={
                own ? (
                  <>
                    You already have it: it opens with your account.{" "}
                    <span className="font-mono">{shortAddress(own)}</span>
                  </>
                ) : ownAddress.isError && !hideAddressError ? (
                  <>
                    We couldn&apos;t read your wallet address.{" "}
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      className="h-auto p-0 text-xs"
                      onClick={() => void ownAddress.refetch()}
                    >
                      Try again
                    </Button>
                  </>
                ) : (
                  "Money lands in the wallet you can spend from."
                )
              }
            />
            <RadioChoice
              value="other"
              title="Another Arkade address"
              hint="For a wallet you already use elsewhere."
            >
              {mode === "other" && (
                <Input
                  {...field}
                  mono
                  placeholder="tark1…"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="Arkade address"
                  className="mt-1"
                />
              )}
            </RadioChoice>
          </RadioGroup>
          {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
        </Field>
      )}
    />
  );
}
