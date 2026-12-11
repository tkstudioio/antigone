"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { CONTRACT_DUST } from "@/lib/contract/fee";
import { computeVerdictSplit } from "@/lib/verdict";
import { formatPrice } from "@/lib/utils";

/** The arbiter picks how much of a disputed coin the buyer gets; nothing is sent or signed here. */
export function AdminVerdictForm({
  coinValue,
  amount,
  fee,
}: {
  coinValue: number;
  amount: number;
  fee: number;
}) {
  const max = Math.max(coinValue - fee, 0);
  const [buyerAmount, setBuyerAmount] = useState(0);

  let split: ReturnType<typeof computeVerdictSplit> | null = null;
  let error: string | null = null;
  try {
    split = computeVerdictSplit({
      value: coinValue,
      fee,
      dust: CONTRACT_DUST,
      buyerAmount,
      amount,
    });
  } catch (e) {
    error = e instanceof Error ? e.message : "Invalid split";
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Verdict</CardTitle>
        <CardDescription>
          Choose how much of the coin the buyer gets; the merchant gets the rest after the gateway
          fee.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Field data-invalid={error !== null}>
          <FieldLabel htmlFor="verdict-buyer">Buyer amount (sats)</FieldLabel>
          <Slider
            aria-label="Buyer amount"
            min={0}
            max={max}
            step={1}
            value={[Math.min(buyerAmount, max)]}
            onValueChange={([v]) => setBuyerAmount(v)}
          />
          <Input
            id="verdict-buyer"
            type="number"
            min={0}
            max={max}
            step={1}
            value={buyerAmount}
            aria-invalid={error !== null}
            onChange={(e) => setBuyerAmount(e.target.value === "" ? 0 : Number(e.target.value))}
          />
          <FieldDescription>0 to {formatPrice(max)} (coin value minus the fee).</FieldDescription>
          {error && <FieldError>{error}</FieldError>}
        </Field>
        <dl className="grid gap-1 text-sm sm:grid-cols-[12rem_1fr]">
          <dt className="text-muted-foreground">Merchant</dt>
          <dd>{split ? formatPrice(split.merchant) : "—"}</dd>
          <dt className="text-muted-foreground">Buyer</dt>
          <dd>{split ? formatPrice(split.buyer) : "—"}</dd>
          <dt className="text-muted-foreground">Gateway fee</dt>
          <dd>{formatPrice(fee)}</dd>
        </dl>
        <div className="space-y-1">
          <Button disabled>Sign verdict</Button>
          <p className="text-xs text-muted-foreground">
            Signing arrives in Phase 4 (task 4.3); this form only previews the split.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
