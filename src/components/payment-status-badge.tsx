import { TriangleAlert } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge, type BadgeStyle } from "@/components/ui/badge";
import type { PaymentFlag } from "@/lib/payment-flags";
import type { PaymentStatus } from "@/lib/payment-status";

export const STATUS_LABELS: Record<PaymentStatus, string> = {
  created: "Created",
  awaiting_payment: "Awaiting payment",
  paid: "Paid",
  released: "Released",
  refunded: "Refunded",
  disputed: "Disputed",
  resolved: "Resolved",
  expired: "Expired",
};

const STATUS_BADGE: Record<PaymentStatus, BadgeStyle> = {
  created: { action: "muted", variant: "outline" },
  awaiting_payment: { action: "muted", variant: "solid" },
  paid: { action: "positive", variant: "outline" },
  released: { action: "positive", variant: "solid" },
  refunded: { action: "muted", variant: "solid" },
  disputed: { action: "negative", variant: "outline" },
  resolved: { action: "primary", variant: "solid" },
  expired: { action: "muted", variant: "outline" },
};

export function PaymentStatusBadge({ status }: { status: PaymentStatus }) {
  return <Badge {...STATUS_BADGE[status]}>{STATUS_LABELS[status]}</Badge>;
}

/** The watcher's flags (docs/lifecycle.md#flags), in the merchant's words. */
export const FLAG_TEXT: Record<PaymentFlag, { label: string; text: string }> = {
  underpaid: {
    label: "Underpaid",
    text: "The buyer paid less than the amount (within the contract's renewal tolerance). The payment stays unpaid: refund it, or after the dispute window it is claimed for you, minus the shortfall.",
  },
  extra_coin: {
    label: "Extra coin",
    text: "More coins were paid to this payment's address (for example, the buyer paid twice). Refund them before the dispute window ends; otherwise they are claimed for you after it.",
  },
  bounced: {
    label: "Bounced",
    text: "The payment's coin fell below the contract's funded amount and went back to the buyer.",
  },
  swept: {
    label: "Swept",
    text: "The Arkade operator swept the coin's batch: recovering it needs a batch swap.",
  },
  unclassified: {
    label: "Unclassified spend",
    text: "A spend of the payment's coin did not match a contract function that moves its status. Check the transactions.",
  },
  no_watch_data: {
    label: "Not watched",
    text: "This payment was registered before watch data was stored: the gateway cannot follow it.",
  },
  ambiguous_renewal: {
    label: "Ambiguous renewal",
    text: "The coin was renewed together with another coin and their renewals cannot be told apart: the watcher stopped and needs a manual check.",
  },
  renew_fee: {
    label: "Renewal fee",
    text: "The operator charged for a renewal, which this gateway cannot pay yet: the coin was not renewed.",
  },
  renew_overdue: {
    label: "Renewal overdue",
    text: "A coin is less than 12 hours from its batch expiry and was not renewed: renew it now or it will be swept.",
  },
  unspendable: {
    label: "Unspendable",
    text: "An automatic spend of one of its coins is refused by the contract's rules: it will never go through on its own.",
  },
};

/** Every flag of a payment with its explanation; nothing when there is none. */
export function PaymentFlags({ flags }: { flags: PaymentFlag[] }) {
  if (flags.length === 0) return null;
  return (
    <Alert action="negative">
      <TriangleAlert />
      <AlertTitle>Needs attention</AlertTitle>
      <AlertDescription>
        <ul className="list-disc space-y-1 pl-5">
          {flags.map((flag) => (
            <li key={flag}>
              <span className="font-semibold">{FLAG_TEXT[flag].label}:</span> {FLAG_TEXT[flag].text}
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}
