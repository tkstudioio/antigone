import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  type BadgeAction,
} from "@tkstudio/design-system";
import { TriangleAlert } from "lucide-react";

import { actionableFlags, flagText, type FlagContext } from "@/lib/payment-flag-text";
import { liveFlags, type PaymentFlag } from "@/lib/payment-flags";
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

/** Flags with their explanation; nothing when there is none. `only` narrows to who can act. */
export function PaymentFlags({
  payment,
  only = "all",
}: {
  payment: FlagContext & { flags: PaymentFlag[] };
  only?: "all" | "actionable";
}) {
  const shown =
    only === "actionable" ? actionableFlags(payment) : liveFlags(payment.flags, payment.status);
  if (shown.length === 0) return null;
  return (
    <Alert action="warning" icon={<TriangleAlert />}>
      <AlertTitle>{only === "actionable" ? "Needs your attention" : "Needs attention"}</AlertTitle>
      <AlertDescription>
        <ul className="flex list-disc flex-col gap-1.5 pl-5">
          {shown.map((flag) => (
            <li key={flag}>
              <span className="font-sans-medium text-foreground">
                {flagText(flag, payment).label}:
              </span>{" "}
              {flagText(flag, payment).text}
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}
