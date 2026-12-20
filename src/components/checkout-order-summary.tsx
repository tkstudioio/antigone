"use client";

import { ShieldCheck } from "lucide-react";

import { Amount, Badge, Card, CardContent, Muted } from "@tkstudio/design-system";
import { Identicon } from "@/components/identicon";
import { PaymentItemsList } from "@/components/payment-items-list";
import { BUYER_STATUS_LABELS } from "@/components/receipt-presentation";
import type { PaymentItem } from "@/lib/payment-items";
import { formatPrice } from "@/lib/utils";

/**
 * The order on top of every stage before the receipt: who, what, how much. Neutral until the
 * contract is verified in this browser; then a small "Checked" mark (never a warning before).
 */
export function CheckoutOrderSummary({
  merchantPubkey,
  merchant,
  description,
  items = [],
  amount,
  status,
  checked,
}: {
  merchantPubkey: string;
  merchant: string;
  description: string;
  /** What is being bought, line by line (as the merchant listed it); empty when not itemised. */
  items?: readonly PaymentItem[];
  amount: number;
  status: string;
  /** The contract passed verification in this browser. */
  checked: boolean;
}) {
  const showStatus = status !== "created" && status !== "awaiting_payment";
  return (
    <Card>
      <CardContent className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <Identicon value={merchantPubkey} size={40} />
          <div className="min-w-0">
            <p className="truncate font-medium">{merchant}</p>
            <Muted className="text-pretty">{description}</Muted>
          </div>
        </div>
        <PaymentItemsList items={items} className="border-y border-border" />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Amount>{formatPrice(amount)}</Amount>
          <div className="flex items-center gap-2">
            {showStatus && (
              <Badge variant="soft" action="muted">
                {BUYER_STATUS_LABELS[status] ?? status}
              </Badge>
            )}
            {checked && (
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <ShieldCheck className="size-3.5 text-positive-text" />
                Checked on this device
              </span>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
