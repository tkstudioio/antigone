"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@tkstudio/design-system";
import { FilterX, Inbox, Search } from "lucide-react";
import { parseAsInteger, parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { match } from "ts-pattern";
import { useDebounceValue } from "usehooks-ts";

import { CreatePaymentDialog } from "@/components/create-payment-dialog";
import { DataPagination } from "@/components/common/data-pagination";
import { EmptyState } from "@/components/common/empty-state";
import { formatDateTime } from "@/components/common/format";
import { FLAG_TEXT, PaymentStatusBadge, STATUS_LABELS } from "@/components/payment-status-badge";
import { useMerchantPayments } from "@/hooks/payments";
import { PAYMENT_STATUSES } from "@/lib/payment-status";
import { formatPrice } from "@/lib/utils";

const STATUS_FILTERS = ["all", ...PAYMENT_STATUSES] as const;

/** The API's page range (`merchantPaymentsQuerySchema`): a hand-edited `?page` is clamped to it. */
const MAX_PAGE = 10_000;

function Rows() {
  return (
    <div className="flex flex-col gap-3 p-4" aria-hidden>
      {Array.from({ length: 5 }).map((_, i) => (
        <div key={i} className="flex items-center gap-4">
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
          <Skeleton className="h-5 w-20 rounded-full" />
          <Skeleton className="hidden h-4 w-20 sm:block" />
        </div>
      ))}
    </div>
  );
}

/** The merchant's payments, newest first: `?page`, `?status` and `?search` live in the URL. */
export function PaymentsTable() {
  return (
    <Card size="sm" className="gap-0 py-0">
      {/* The page is prerendered: the URL-state readers must sit under a Suspense boundary. */}
      <Suspense fallback={<Rows />}>
        <PaymentsContent />
      </Suspense>
    </Card>
  );
}

function PaymentsContent() {
  const [query, setQuery] = useQueryStates({
    page: parseAsInteger.withDefault(1),
    status: parseAsStringLiteral(STATUS_FILTERS).withDefault("all"),
    search: parseAsString.withDefault(""),
  });
  const [inputValue, setInputValue] = useState(query.search);
  const [debouncedInput] = useDebounceValue(inputValue, 350);

  useEffect(() => {
    if (debouncedInput === query.search) return;
    setQuery({ search: debouncedInput, page: 1 });
  }, [debouncedInput]); // eslint-disable-line react-hooks/exhaustive-deps

  const page = Math.min(MAX_PAGE, Math.max(1, query.page));
  const payments = useMerchantPayments({ ...query, page });
  const filtered = query.search !== "" || query.status !== "all";

  function clearFilters() {
    setInputValue("");
    setQuery({ search: "", status: "all", page: 1 });
  }

  return (
    <>
      <div className="flex flex-col gap-2 border-b border-border p-4 sm:flex-row">
        <InputGroup className="sm:flex-1">
          <InputGroupAddon>
            <Search aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            placeholder="Search by id, reference or description"
            aria-label="Search payments"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
          />
        </InputGroup>
        <Select
          value={query.status}
          onValueChange={(status) =>
            setQuery({ status: status as (typeof STATUS_FILTERS)[number], page: 1 })
          }
        >
          <SelectTrigger className="sm:w-52" aria-label="Status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUS_FILTERS.map((status) => (
              <SelectItem key={status} value={status}>
                {status === "all" ? "All statuses" : STATUS_LABELS[status]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {match(payments)
        .with({ isPending: true }, () => <Rows />)
        .with({ isError: true }, () => (
          <div className="p-4">
            <Alert action="negative">
              <AlertTitle>Could not load the payments</AlertTitle>
              <AlertDescription>Check your connection and reload the page.</AlertDescription>
            </Alert>
          </div>
        ))
        .with({ isSuccess: true }, ({ data }) => {
          const { data: rows, total, pageSize } = data;
          const totalPages = Math.ceil(total / pageSize);

          if (rows.length === 0 && total > 0) {
            return (
              <EmptyState
                icon={<Inbox aria-hidden />}
                title={`No payments on page ${page}`}
                description={`There ${totalPages === 1 ? "is 1 page" : `are ${totalPages} pages`} of payments.`}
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
            );
          }

          if (rows.length === 0 && filtered) {
            return (
              <EmptyState
                icon={<FilterX aria-hidden />}
                title="No payments match these filters"
                description="Try another search or status."
                action={
                  <Button variant="outline" action="muted" size="sm" onClick={clearFilters}>
                    Clear filters
                  </Button>
                }
              />
            );
          }

          if (rows.length === 0) {
            return (
              <EmptyState
                icon={<Inbox aria-hidden />}
                title="No payments yet"
                description="Create one for a customer at the counter, or from your server with POST /api/v1/payments. It shows up here."
                action={<CreatePaymentDialog />}
              />
            );
          }

          return (
            <>
              <Table aria-label="Payments" className="min-w-176">
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-4">Payment</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead align="right">Amount</TableHead>
                    <TableHead align="right">Received</TableHead>
                    <TableHead className="pr-4">Created</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="max-w-72 pl-4">
                        <Link
                          href={`/payments/${row.id}`}
                          className="flex flex-col rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span className="truncate font-sans-medium text-foreground underline-offset-4 hover:underline">
                            {row.description}
                          </span>
                          <span className="truncate font-mono text-xs text-muted-foreground">
                            {row.reference ? `${row.reference} · ` : ""}
                            {row.id}
                          </span>
                        </Link>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          <PaymentStatusBadge status={row.status} />
                          {row.buyerRelease && row.status === "paid" && (
                            <Badge variant="soft" action="positive">
                              Release signed
                            </Badge>
                          )}
                          {row.flags.map((flag) => (
                            <Badge key={flag} variant="soft" action="warning">
                              {FLAG_TEXT[flag].label}
                            </Badge>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell align="right" className="whitespace-nowrap tabular-nums">
                        {formatPrice(row.amount)}
                      </TableCell>
                      <TableCell
                        align="right"
                        className="whitespace-nowrap text-muted-foreground tabular-nums"
                      >
                        {row.paidAmount === null ? "—" : formatPrice(row.paidAmount)}
                      </TableCell>
                      <TableCell className="pr-4 whitespace-nowrap text-muted-foreground">
                        {formatDateTime(row.createdAt)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <DataPagination
                page={page}
                totalPages={totalPages}
                total={total}
                noun={["payment", "payments"]}
                onPageChange={(next) => setQuery({ page: next })}
              />
            </>
          );
        })
        .otherwise(() => null)}
    </>
  );
}
