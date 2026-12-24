import { Check } from "lucide-react";

import { wasCancelled, type MerchantPaymentDetail } from "@/hooks/payments";
import { cn } from "@/lib/utils";

type StepState = "done" | "current" | "upcoming";
type Step = { label: string; state: StepState; note?: string };

const time = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : undefined;

/** The steps of a payment, from its link to where the money ended up. */
function paymentSteps(
  payment: MerchantPaymentDetail,
  terms: { claimAt: string | null; arbitrateBy: string | null }
): Step[] {
  const created: Step = { label: "Created", state: "done", note: time(payment.createdAt) };
  const paid: Step = { label: "Paid", state: "done", note: time(payment.paidAt) };
  const settled = time(payment.settledAt);
  const payout: Step = { label: "Paid out", state: "upcoming" };
  const arrival = time(terms.claimAt);

  switch (payment.status) {
    case "created":
      return [
        created,
        {
          label: "Waiting for the customer",
          state: "current",
          note: `Link valid until ${time(payment.expiresAt)}`,
        },
        payout,
      ];
    case "awaiting_payment":
      return payment.paidAmount !== null
        ? [created, { label: "Paid less than asked", state: "current" }]
        : [created, { label: "Customer is paying", state: "current" }, payout];
    case "paid":
      return [
        created,
        paid,
        { label: "On hold", state: "current", note: "The customer can still report a problem" },
        { ...payout, note: arrival },
      ];
    case "released":
      return [
        created,
        ...(payment.paidAt ? [paid] : []),
        { label: "Paid out", state: "done", note: settled },
      ];
    case "refunded":
      return [
        created,
        ...(payment.paidAt ? [paid] : []),
        { label: "Refunded", state: "done", note: settled },
      ];
    case "disputed":
      return [
        created,
        paid,
        {
          label: "Under review",
          state: "current",
          note: terms.arbitrateBy ? `Decision by ${time(terms.arbitrateBy)}` : undefined,
        },
      ];
    case "resolved":
      return [created, paid, { label: "Review closed", state: "done", note: settled }];
    case "expired":
      if (payment.paidAmount !== null) {
        return [created, { label: "Paid less than asked", state: "current" }];
      }
      return wasCancelled(payment)
        ? [created, { label: "Link cancelled", state: "done" }]
        : [created, { label: "Expired", state: "done", note: time(payment.expiresAt) }];
  }
}

/** Where the payment is, as a vertical list of steps with their dates. */
export function PaymentTimeline({
  payment,
  terms,
}: {
  payment: MerchantPaymentDetail;
  terms: { claimAt: string | null; arbitrateBy: string | null };
}) {
  const steps = paymentSteps(payment, terms);
  return (
    <ol className="flex flex-col">
      {steps.map((step, index) => (
        <li
          key={step.label}
          aria-current={step.state === "current" ? "step" : undefined}
          className="flex gap-3"
        >
          <span aria-hidden className="flex flex-col items-center">
            <span
              className={cn(
                "flex size-5 shrink-0 items-center justify-center rounded-full border",
                step.state === "done" && "border-transparent bg-positive/15 text-positive-text",
                step.state === "current" && "border-primary",
                step.state === "upcoming" && "border-border"
              )}
            >
              {step.state === "done" && <Check className="size-3" />}
              {step.state === "current" && <span className="size-2 rounded-full bg-primary" />}
            </span>
            {index < steps.length - 1 && <span className="my-1 w-px flex-1 bg-border" />}
          </span>
          <div className={cn("flex min-w-0 flex-col", index < steps.length - 1 && "pb-4")}>
            <span
              className={cn(
                "text-sm",
                step.state === "upcoming"
                  ? "text-muted-foreground"
                  : "font-sans-medium text-foreground"
              )}
            >
              {step.label}
            </span>
            {step.note && <span className="text-xs text-muted-foreground">{step.note}</span>}
          </div>
        </li>
      ))}
    </ol>
  );
}
