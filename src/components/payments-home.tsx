"use client";

import { useState } from "react";
import Link from "next/link";
import { Button, Skeleton } from "@tkstudio/design-system";
import { Plus } from "lucide-react";

import { CreatePaymentDialog } from "@/components/create-payment-dialog";
import { MerchantSetup } from "@/components/merchant-setup";
import { PageHeader } from "@/components/page-header";
import { rowNeedsAttention } from "@/lib/payment-flag-text";
import { PaymentsTable } from "@/components/payments-table";
import { useMerchantSettingsQuery } from "@/hooks/merchant";
import { useMerchantPayments } from "@/hooks/payments";
import { cn } from "@/lib/utils";

function Tile({
  label,
  value,
  href,
  highlight = false,
}: {
  label: string;
  value: number;
  href?: string;
  highlight?: boolean;
}) {
  const body = (
    <>
      <span
        className={cn(
          "text-2xl leading-none font-sans-semibold tabular-nums",
          highlight ? "text-warning-text" : "text-foreground"
        )}
      >
        {value.toLocaleString("en-US")}
      </span>
      <span className="text-xs text-muted-foreground">{label}</span>
    </>
  );
  const className = cn(
    "flex flex-col gap-1.5 rounded-lg border p-4 outline-none",
    highlight ? "border-warning/30 bg-warning/10" : "border-border bg-card",
    href && "transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
  );
  return href ? (
    <Link href={href} className={className}>
      {body}
    </Link>
  ) : (
    <div className={className}>{body}</div>
  );
}

/**
 * The work surface once the shop is set up: what needs the merchant now, what is waiting for a
 * customer, what is on hold and what was paid out. Computed from the newest page of the list the
 * table below already loads (same query, one request), so with more than a page of payments the
 * numbers say they cover the latest ones.
 */
function Summary() {
  const payments = useMerchantPayments({ page: 1, status: "all", search: "" });
  if (!payments.isSuccess) {
    return payments.isPending ? <Skeleton className="h-[74px] w-full" aria-hidden /> : null;
  }
  const { data: rows, total, pageSize } = payments.data;
  if (rows.length === 0) return null;
  const count = (test: (status: string) => boolean) =>
    rows.filter((row) => test(row.status)).length;
  const attention = rows.filter(rowNeedsAttention).length;

  return (
    <section aria-label="Summary" className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile
          label="Need your attention"
          value={attention}
          highlight={attention > 0}
          href={attention > 0 ? "/dashboard?status=attention" : undefined}
        />
        <Tile
          label="Waiting for customers"
          value={count((s) => s === "created" || s === "awaiting_payment")}
        />
        <Tile label="Paid · on hold" value={count((s) => s === "paid")} />
        <Tile label="Paid out" value={count((s) => s === "released")} />
      </div>
      {total > pageSize && (
        <p className="text-xs text-muted-foreground">Your latest {pageSize} payments.</p>
      )}
    </section>
  );
}

/**
 * The payments page. Until the account is set up it is only the setup wizard: no list, no other
 * action. Afterwards the summary, the New payment action and the list.
 */
export function PaymentsHome() {
  const settings = useMerchantSettingsQuery();
  const [creating, setCreating] = useState(false);
  // The settings exist as soon as the wizard saves the business: this keeps the wizard up between its two
  // requests (on the currency step, to try the second again) and on its last step.
  const [inSetup, setInSetup] = useState(false);
  const needsSetup = settings.isSuccess && settings.data.merchant === null;

  if (settings.isPending) {
    return (
      <div className="flex flex-col gap-6" aria-hidden>
        <Skeleton className="h-16 w-full max-w-sm" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (needsSetup || inSetup) {
    return (
      <MerchantSetup
        onSaving={() => setInSetup(true)}
        onClose={() => setInSetup(false)}
        onCreatePayment={() => {
          setInSetup(false);
          setCreating(true);
        }}
      />
    );
  }

  return (
    <>
      <PageHeader
        title="Payments"
        description="Take a payment, then follow it until it reaches your wallet."
        actions={
          <Button onClick={() => setCreating(true)}>
            <Plus /> New payment
          </Button>
        }
      />
      <Summary />
      <PaymentsTable />
      <CreatePaymentDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}
