"use client";

import { Field, FieldLabel, RadioGroup } from "@tkstudio/design-system";

import { RadioChoice } from "@/components/common/radio-choice";
import type { CurrencyChoice } from "@/lib/merchant/setup";

const OPTIONS: { value: CurrencyChoice; label: string }[] = [
  { value: "EUR", label: "Euro (€)" },
  { value: "USD", label: "US dollar ($)" },
  { value: "sats", label: "Bitcoin (sats)" },
];

/**
 * The currency of a merchant's prices, shared by the account setup and the Settings page. `null`: nothing chosen yet.
 */
export function CurrencyField({
  value,
  onChange,
  disabled,
}: {
  value: CurrencyChoice | null;
  onChange: (value: CurrencyChoice) => void;
  disabled?: boolean;
}) {
  return (
    <Field disabled={disabled}>
      <FieldLabel className="sr-only">Currency</FieldLabel>
      <RadioGroup
        value={value ?? ""}
        onValueChange={(next) => onChange(next as CurrencyChoice)}
        disabled={disabled}
      >
        {OPTIONS.map((option) => (
          <RadioChoice key={option.value} value={option.value} title={option.label} />
        ))}
      </RadioGroup>
    </Field>
  );
}
