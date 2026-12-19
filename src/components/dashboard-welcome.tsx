"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Skeleton,
} from "@tkstudio/design-system";
import { Plus } from "lucide-react";

import { CreatePaymentDialog } from "@/components/create-payment-dialog";
import { PageHeader } from "@/components/page-header";
import { rowNeedsAttention } from "@/components/payment-status-badge";
import { QuickSetupFields } from "@/components/quick-setup";
import { useMerchantPayments, useQuickSetup } from "@/hooks/payments";
import { cn } from "@/lib/utils";

/** First run: name the shop, confirm where the money goes, and land straight in "New payment". */
function FirstRunCard({ onReady }: { onReady: () => void }) {
  const setup = useQuickSetup();

  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle>Start accepting payments</CardTitle>
        <CardDescription>You are one click from your first payment.</CardDescription>
      </CardHeader>
      <CardContent>
        <QuickSetupFields setup={setup} />
      </CardContent>
      <CardFooter>
        <Button
          size="lg"
          loading={setup.saving}
          disabled={!setup.canSave}
          onClick={async () => {
            if (await setup.submit()) onReady();
          }}
        >
          <Plus /> Create your first payment
        </Button>
      </CardFooter>
    </Card>
  );
}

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
 * The top of the dashboard. A merchant with no settings sees one card that sets the shop up and
 * opens "New payment"; afterwards the summary and the New payment action. Navigation and the
 * account key live in the sidebar and the user menu.
 */
export function DashboardWelcome() {
  const setup = useQuickSetup();
  const [creating, setCreating] = useState(false);

  return (
    <>
      <PageHeader
        title="Payments"
        description="Take a payment, then follow it until it reaches your wallet."
        actions={
          !setup.needsSetup && !setup.settingsLoading ? (
            <Button onClick={() => setCreating(true)}>
              <Plus /> New payment
            </Button>
          ) : undefined
        }
      />
      {setup.settingsLoading ? (
        <Skeleton className="h-[74px] w-full" aria-hidden />
      ) : setup.needsSetup ? (
        <FirstRunCard onReady={() => setCreating(true)} />
      ) : (
        <Summary />
      )}
      <CreatePaymentDialog open={creating} onOpenChange={setCreating} hideTrigger />
    </>
  );
}
