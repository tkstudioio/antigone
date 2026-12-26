import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  type BadgeAction,
} from "@tkstudio/design-system";
import { TriangleAlert } from "lucide-react";

import type { PaymentFlag } from "@/lib/payment-flags";
import type { PaymentStatus } from "@/lib/payment-status";

/** Who is reading the label: the words differ because each one cares about something else. */
export type StatusAudience = "merchant" | "buyer" | "admin";

/** The neutral names (admin screens, and sentences like "This payment is paid"). */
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

const MERCHANT_LABELS: Record<PaymentStatus, string> = {
  created: "Link not opened",
  awaiting_payment: "Customer is paying",
  paid: "Paid · on hold",
  released: "Paid out",
  refunded: "Refunded",
  disputed: "Under review",
  resolved: "Review closed",
  expired: "Expired",
};

const BUYER_LABELS: Record<PaymentStatus, string> = {
  created: "Not paid yet",
  awaiting_payment: "Not paid yet",
  paid: "Paid · protected",
  released: "Completed",
  refunded: "Refunded",
  disputed: "Under review",
  resolved: "Review closed",
  expired: "Expired",
};

const STATUS_ACTION: Record<PaymentStatus, BadgeAction> = {
  created: "muted",
  awaiting_payment: "warning",
  paid: "positive",
  released: "positive",
  refunded: "muted",
  disputed: "negative",
  resolved: "primary",
  expired: "muted",
};

/** What refines a label beyond the status alone. All optional: a list row has only some of it. */
export type StatusContext = {
  paidAmount?: number | null;
  refundedAmount?: number | null;
  /** The merchant cancelled the link (an `expired` payment that never reached a contract). */
  cancelled?: boolean;
};

/** The label of a status for an audience ("Partially refunded", "Cancelled" where it is known). */
export function paymentStatusLabel(
  status: PaymentStatus,
  audience: StatusAudience = "buyer",
  context: StatusContext = {}
): string {
  if (audience === "admin") return STATUS_LABELS[status];
  if (status === "refunded") {
    const { paidAmount, refundedAmount } = context;
    if (
      typeof paidAmount === "number" &&
      typeof refundedAmount === "number" &&
      refundedAmount < paidAmount
    ) {
      return "Partially refunded";
    }
  }
  if (audience === "merchant") {
    if (status === "expired" && context.cancelled) return "Cancelled";
    return MERCHANT_LABELS[status];
  }
  return BUYER_LABELS[status];
}

export function PaymentStatusBadge({
  status,
  audience = "buyer",
  paidAmount,
  refundedAmount,
  cancelled,
}: {
  status: PaymentStatus;
  /** Defaults to the buyer's words, the safe public choice. */
  audience?: StatusAudience;
} & StatusContext) {
  return (
    <Badge variant="soft" action={STATUS_ACTION[status]}>
      {paymentStatusLabel(status, audience, { paidAmount, refundedAmount, cancelled })}
    </Badge>
  );
}

type FlagText = {
  label: string;
  /** One short sentence: what it means and what to do. */
  text: string;
  /** The merchant can do something about it: shown prominently; the rest sits in technical details. */
  actionable: boolean;
};

/** The watcher's flags (docs/lifecycle.md#flags), in plain words. */
export const FLAG_TEXT: Record<PaymentFlag, FlagText> = {
  underpaid: {
    label: "Underpaid",
    text: "The customer paid less than the amount. Refund them, or keep what arrived once the review period ends.",
    actionable: true,
  },
  extra_coin: {
    label: "Paid twice",
    text: "More than one payment arrived for this link. Refund the extra one before the review period ends, or it pays out to you.",
    actionable: true,
  },
  carries_asset: {
    label: "Unsupported token",
    text: "The funds arrived with a token attached, so they cannot be paid out or refunded from here. Do not ship on this payment: contact support.",
    actionable: true,
  },
  coin_at_risk: {
    label: "Arrived close to expiry",
    text: "The funds arrived expired or about to expire on the network. The payment counts as paid only once they are renewed: ship only if its status is Paid.",
    actionable: true,
  },
  late: {
    label: "Paid late",
    text: "The customer paid after the time to pay had ended. Check that the price still holds before you ship, or refund them.",
    actionable: true,
  },
  bounced: {
    label: "Returned to customer",
    text: "The payment went back to the customer automatically.",
    actionable: false,
  },
  swept: {
    label: "Recovery needed",
    text: "The network expired these funds before they were renewed. Recovering them needs a manual step: contact support.",
    actionable: true,
  },
  unclassified: {
    label: "Unexpected movement",
    text: "The funds moved in a way this page does not recognise. Check the transactions.",
    actionable: false,
  },
  no_watch_data: {
    label: "Not monitored",
    text: "This payment was created before monitoring data was stored, so it is not followed automatically.",
    actionable: false,
  },
  ambiguous_renewal: {
    label: "Needs a manual check",
    text: "The automatic renewal could not be matched to one payment, so monitoring stopped.",
    actionable: false,
  },
  renew_fee: {
    label: "Renewal blocked by a fee",
    text: "A fee was charged for a renewal that cannot be paid yet, so the funds were not renewed.",
    actionable: false,
  },
  renew_overdue: {
    label: "Renewal overdue",
    text: "These funds are close to expiring on the network. Open technical details and press Renew now.",
    actionable: true,
  },
  unspendable: {
    label: "Automatic payout blocked",
    text: "An automatic step on these funds is refused by the rules and will not go through on its own.",
    actionable: false,
  },
};

/** The flags the merchant can act on (`PaymentFlags` shows them prominently). */
export function actionableFlags(flags: PaymentFlag[]): PaymentFlag[] {
  return flags.filter((flag) => FLAG_TEXT[flag].actionable);
}

/**
 * Whether a payments-list row wants the merchant's attention: an actionable flag, a customer who
 * confirmed the delivery (collect now), or a review to reply to. Computed from the row alone.
 */
export function rowNeedsAttention(row: {
  status: PaymentStatus;
  flags: PaymentFlag[];
  buyerRelease: boolean;
}): boolean {
  return (
    actionableFlags(row.flags).length > 0 ||
    row.status === "disputed" ||
    (row.buyerRelease && row.status === "paid")
  );
}

/** Flags with their explanation; nothing when there is none. `only` narrows to who can act. */
export function PaymentFlags({
  flags,
  only = "all",
}: {
  flags: PaymentFlag[];
  only?: "all" | "actionable";
}) {
  const shown = only === "actionable" ? actionableFlags(flags) : flags;
  if (shown.length === 0) return null;
  return (
    <Alert action="warning" icon={<TriangleAlert />}>
      <AlertTitle>{only === "actionable" ? "Needs your attention" : "Needs attention"}</AlertTitle>
      <AlertDescription>
        <ul className="flex list-disc flex-col gap-1.5 pl-5">
          {shown.map((flag) => (
            <li key={flag}>
              <span className="font-sans-medium text-foreground">{FLAG_TEXT[flag].label}:</span>{" "}
              {FLAG_TEXT[flag].text}
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}
