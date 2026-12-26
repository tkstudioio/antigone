"use client";

import { Suspense } from "react";
import Link from "next/link";
import { Gavel, ShieldCheck } from "lucide-react";
import { parseAsInteger, parseAsStringLiteral, useQueryStates } from "nuqs";
import { match } from "ts-pattern";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  SegmentedControl,
  SegmentedControlItem,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@tkstudio/design-system";

import { DataPagination } from "@/components/common/data-pagination";
import { EmptyState } from "@/components/common/empty-state";
import { TableSkeleton } from "@/components/common/table-skeleton";
import { formatDateTime } from "@/components/common/format";
import { useAdminDisputes } from "@/hooks/admin";
import { formatPrice } from "@/lib/utils";

/** The API's page range (`adminDisputesQuerySchema`): a hand-edited `?page` is clamped to it. */
const MAX_PAGE = 10_000;
const FILTERS = ["disputed", "attention"] as const;
const FILTER_LABELS: Record<(typeof FILTERS)[number], string> = {
  disputed: "Disputed",
  attention: "Needs attention",
};
/** Under this much time left, the deadline is shown as a warning. */
const URGENT_MS = 48 * 3_600_000;

/** Time to the arbitration deadline, from the browser clock. */
export function timeLeft(arbitrateBy: string | null, now = Date.now()) {
  if (!arbitrateBy) return "—";
  const ms = new Date(arbitrateBy).getTime() - now;
  if (ms <= 0) return "Past deadline";
  const hours = Math.floor(ms / 3_600_000);
  return hours >= 48
    ? `${Math.floor(hours / 24)} d`
    : `${hours} h ${Math.floor((ms % 3_600_000) / 60_000)} m`;
}

/** Badge colour of the time left: negative once past, warning when little is left. */
export function timeLeftAction(arbitrateBy: string | null, now = Date.now()) {
  if (!arbitrateBy) return "muted" as const;
  const ms = new Date(arbitrateBy).getTime() - now;
  if (ms <= 0) return "negative" as const;
  return ms < URGENT_MS ? ("warning" as const) : ("muted" as const);
}

/** Disputed payments by arbitration deadline; "Needs attention" lists swept and unrolled ones. State lives in the URL. */
export function AdminDisputesTable() {
  return (
    <Card size="sm" className="gap-0 py-0">
      {/* The page is prerendered: the URL-state reader must sit under a Suspense boundary. */}
      <Suspense fallback={<TableSkeleton />}>
        <DisputesContent />
      </Suspense>
    </Card>
  );
}

function DisputesContent() {
  const [query, setQuery] = useQueryStates({
    page: parseAsInteger.withDefault(1),
    filter: parseAsStringLiteral(FILTERS).withDefault("disputed"),
  });
  const page = Math.min(MAX_PAGE, Math.max(1, query.page));
  const disputes = useAdminDisputes(page, query.filter);

  return (
    <>
      <div className="flex border-b border-border p-4">
        <SegmentedControl
          aria-label="Dispute filter"
          value={query.filter}
          onValueChange={(f) => setQuery({ filter: f as (typeof FILTERS)[number], page: 1 })}
        >
          {FILTERS.map((f) => (
            <SegmentedControlItem key={f} value={f}>
              {FILTER_LABELS[f]}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
      {match(disputes)
        .with({ isPending: true }, () => <TableSkeleton />)
        .with({ isError: true }, () => (
          <div className="p-5">
            <Alert action="negative">
              <AlertTitle>Could not load the disputes</AlertTitle>
              <AlertDescription>Reload the page to try again.</AlertDescription>
            </Alert>
          </div>
        ))
        .with({ isSuccess: true }, ({ data }) => {
          const { data: rows, total, pageSize } = data;
          const totalPages = Math.ceil(total / pageSize);

          if (rows.length === 0) {
            return total > 0 ? (
              <EmptyState
                icon={<Gavel />}
                title={`No disputes on page ${page}`}
                action={
                  <Button
                    variant="outline"
                    action="muted"
                    size="sm"
                    onClick={() => setQuery({ page: 1 })}
                  >
                    Go to page 1
                  </Button>
                }
              />
            ) : query.filter === "disputed" ? (
              <EmptyState
                icon={<Gavel />}
                title="No open disputes"
                description="When a buyer disputes a payment, it shows up here until you rule on it."
              />
            ) : (
              <EmptyState
                icon={<ShieldCheck />}
                title="Nothing needs attention"
                description="Payments whose funds expired or were forced on-chain are listed here."
              />
            );
          }

          return (
            <>
              <Table aria-label="Disputes">
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-5">Merchant</TableHead>
                    <TableHead>Payment</TableHead>
                    <TableHead align="right">Amount</TableHead>
                    <TableHead align="right">Fee</TableHead>
                    <TableHead>Disputed</TableHead>
                    <TableHead className="pr-5">Time left</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="max-w-56 truncate pl-5 font-sans-medium text-foreground">
                        {row.merchantName}
                      </TableCell>
                      <TableCell>
                        <Link
                          href={`/admin/disputes/${row.id}`}
                          className="block max-w-40 truncate font-mono text-xs text-primary-text hover:underline"
                        >
                          {row.id}
                        </Link>
                      </TableCell>
                      <TableCell align="right" className="whitespace-nowrap tabular-nums">
                        {formatPrice(row.amount)}
                      </TableCell>
                      <TableCell align="right" className="whitespace-nowrap tabular-nums">
                        {formatPrice(row.fee)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-muted-foreground">
                        {formatDateTime(row.disputedAt)}
                      </TableCell>
                      <TableCell className="pr-5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="soft" action={timeLeftAction(row.arbitrateBy)}>
                            {timeLeft(row.arbitrateBy)}
                          </Badge>
                          {row.flag && (
                            <Badge variant="soft" action="negative">
                              {row.flag === "unrolled" ? "On-chain" : "Swept"}
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <DataPagination
                page={page}
                totalPages={totalPages}
                hideOnSinglePage
                onPageChange={(p) => setQuery({ page: p })}
              />
            </>
          );
        })
        .otherwise(() => null)}
    </>
  );
}
