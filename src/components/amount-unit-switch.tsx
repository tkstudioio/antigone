"use client";

import { SegmentedControl, SegmentedControlItem } from "@tkstudio/design-system";
import type { AmountUnit } from "@/lib/amount-unit";
import type { Currency } from "@/lib/rate/money";

const SIGNS: Record<Currency, string> = { USD: "$", EUR: "€" };

/** "€ | sats" on the receipt of a priced payment: how this browser shows its amounts. */
export function AmountUnitSwitch({
  currency,
  unit,
  onChange,
}: {
  currency: Currency;
  unit: AmountUnit;
  onChange: (unit: AmountUnit) => void;
}) {
  return (
    <SegmentedControl
      aria-label="Show amounts in"
      value={unit}
      onValueChange={(next) => onChange(next as AmountUnit)}
    >
      <SegmentedControlItem value="currency">{SIGNS[currency]}</SegmentedControlItem>
      <SegmentedControlItem value="sats">sats</SegmentedControlItem>
    </SegmentedControl>
  );
}
