"use client";

import { ShieldCheck } from "lucide-react";

import { Badge } from "@tkstudio/design-system";
import { Ticket, TicketSection } from "@/components/common/ticket";
import { Identicon } from "@/components/identicon";
import { PrintedOrder } from "@/components/printed-order";
import { BUYER_STATUS_LABELS } from "@/components/receipt-presentation";
import type { PaymentItem } from "@/lib/payment-items";

/**
 * The paper receipt of every stage before the payment: the printed order (who, what, how much),
 * then, past the perforation, the stage itself (`children`). Neutral until the contract is
 * verified in this browser; then a small "Checked" mark (never a warning before).
 */
export function CheckoutTicket({
  merchantPubkey,
  merchant,
  description,
  items = [],
  amount,
  status,
  checked,
  children,
}: {
  merchantPubkey: string;
  merchant: string;
  description: string;
  /** What is being bought, line by line (as the merchant listed it); empty when not itemised. */
  items?: readonly PaymentItem[];
  amount: number | null;
  status: string;
  /** The contract passed verification in this browser. */
  checked: boolean;
  /** The stage; null when it has nothing to add on the paper. */
  children: React.ReactNode;
}) {
  const showStatus = status !== "created" && status !== "awaiting_payment";
  return (
    <Ticket medallion={<Identicon value={merchantPubkey} size={64} />}>
      <TicketSection className="gap-6 pt-2 font-mono">
        <PrintedOrder merchant={merchant} description={description} items={items} amount={amount} />
        {(showStatus || checked) && (
          <div className="flex flex-wrap items-center justify-center gap-2 font-sans">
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
        )}
      </TicketSection>
      {children && <TicketSection>{children}</TicketSection>}
    </Ticket>
  );
}
