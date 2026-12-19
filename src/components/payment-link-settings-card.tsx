"use client";

import {
  Field,
  FieldDescription,
  FieldLabel,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tkstudio/design-system";

import { LINK_TTL_PRESETS, linkTtlLabel } from "@/lib/payment-link";

/** The select value meaning "no lifetime of my own": new links use the standard one. */
export const STANDARD_LINK_TTL = "default";

/** The select value for a stored lifetime (`null`: the standard one). */
export function linkTtlValue(minutes: number | null): string {
  return minutes === null ? STANDARD_LINK_TTL : String(minutes);
}

/** The lifetime a select value stands for (`null`: the standard one). */
export function linkTtlFromValue(value: string): number | null {
  return value === STANDARD_LINK_TTL ? null : Number(value);
}

/**
 * How long a new payment link can be opened: a preset or the standard lifetime. A field of the
 * settings form (saved with it), not a card of its own.
 */
export function LinkLifetimeField({
  value,
  onChange,
  stored,
  standardMinutes,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  /** The saved lifetime: a value that is not a preset still shows (set through the API). */
  stored: number | null;
  /** The lifetime links get when none is chosen. */
  standardMinutes: number;
  disabled?: boolean;
}) {
  const options =
    stored === null || LINK_TTL_PRESETS.some((p) => p.minutes === stored)
      ? LINK_TTL_PRESETS
      : [...LINK_TTL_PRESETS, { minutes: stored, label: linkTtlLabel(stored) }];

  return (
    <Field disabled={disabled}>
      <FieldLabel>Payment link lifetime</FieldLabel>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger className="w-full sm:w-72">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={STANDARD_LINK_TTL}>
            Standard ({linkTtlLabel(standardMinutes)})
          </SelectItem>
          {options.map((p) => (
            <SelectItem key={p.minutes} value={String(p.minutes)}>
              {p.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FieldDescription>
        How long a new link can be opened. Each payment can still pick its own.
      </FieldDescription>
    </Field>
  );
}
