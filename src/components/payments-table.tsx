"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { Search } from "lucide-react";
import { parseAsInteger, parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { match } from "ts-pattern";
import { useDebounceValue } from "usehooks-ts";

import { FLAG_TEXT, PaymentStatusBadge, STATUS_LABELS } from "@/components/payment-status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useMerchantPayments } from "@/hooks/payments";
import { PAYMENT_STATUSES } from "@/lib/payment-status";
import { formatPrice } from "@/lib/utils";

const STATUS_FILTERS = ["all", ...PAYMENT_STATUSES] as const;

const formatDate = (value: string) => new Date(value).toLocaleString("en-US");
/** The API's page range (`merchantPaymentsQuerySchema`): a hand-edited `?page` is clamped to it. */
const MAX_PAGE = 10_000;

function Rows() {
  return (
    <div className="flex flex-col gap-2">
      {Array.from({ length: 5 }).map((_, i) => (
        <Skeleton key={i} className="h-12 w-full" />
      ))}
    </div>
  );
}

/** The merchant's payments, newest first: `?page`, `?status` and `?search` live in the URL. */
export function PaymentsTable() {
  return (
    <Card>
      <CardContent>
        {/* The page is prerendered: the URL-state readers must sit under a Suspense boundary. */}
        <Suspense fallback={<Rows />}>
          <PaymentsContent />
        </Suspense>
      </CardContent>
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

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2 sm:flex-row">
        <InputGroup className="sm:flex-1">
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            placeholder="Search by id, reference or description"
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
          <SelectTrigger className="sm:w-48" aria-label="Status">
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
          <Alert action="negative">
            <AlertTitle>Could not load the payments</AlertTitle>
          </Alert>
        ))
        .with({ isSuccess: true }, ({ data }) => {
          const { data: rows, total, pageSize } = data;
          const totalPages = Math.ceil(total / pageSize);

          if (rows.length === 0 && total > 0) {
            return (
              <Alert action="muted">
                <AlertTitle>No payments on page {page}</AlertTitle>
                <AlertDescription>
                  <p>
                    There {totalPages === 1 ? "is 1 page" : `are ${totalPages} pages`} of payments.
                  </p>
                  <Button variant="outline" size="sm" onClick={() => setQuery({ page: 1 })}>
                    Go to page 1
                  </Button>
                </AlertDescription>
              </Alert>
            );
          }

          if (rows.length === 0) {
            return (
              <Alert action="muted">
                <AlertTitle>No payments</AlertTitle>
                <AlertDescription>
                  {query.search || query.status !== "all"
                    ? "Nothing matches these filters."
                    : "Payments you create with the API (POST /api/v1/payments) appear here."}
                </AlertDescription>
              </Alert>
            );
          }

          return (
            <>
              <p className="text-sm text-muted-foreground">
                {total.toLocaleString("en-US")} {total === 1 ? "payment" : "payments"}
              </p>
              <div className="rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Payment</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                      <TableHead className="text-right">Received</TableHead>
                      <TableHead>Created</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((row) => (
                      <TableRow key={row.id}>
                        <TableCell className="max-w-72">
                          <Link href={`/payments/${row.id}`} className="flex flex-col">
                            <span className="truncate underline-offset-4 hover:underline">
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
                              <Badge action="positive" variant="solid">
                                Release signed
                              </Badge>
                            )}
                            {row.flags.map((flag) => (
                              <Badge key={flag} action="negative" variant="outline">
                                {FLAG_TEXT[flag].label}
                              </Badge>
                            ))}
                          </div>
                        </TableCell>
                        <TableCell className="text-right">{formatPrice(row.amount)}</TableCell>
                        <TableCell className="text-right">
                          {row.paidAmount === null ? "—" : formatPrice(row.paidAmount)}
                        </TableCell>
                        <TableCell>{formatDate(row.createdAt)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              {totalPages > 1 && (
                <div className="flex items-center justify-end gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page <= 1}
                    onClick={() => setQuery({ page: page - 1 })}
                  >
                    Previous
                  </Button>
                  <span className="text-sm text-muted-foreground">
                    {page} / {totalPages}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page >= totalPages}
                    onClick={() => setQuery({ page: page + 1 })}
                  >
                    Next
                  </Button>
                </div>
              )}
            </>
          );
        })
        .otherwise(() => null)}
    </div>
  );
}
