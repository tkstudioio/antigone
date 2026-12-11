"use client";

import { Suspense } from "react";
import Link from "next/link";
import { parseAsInteger, parseAsStringLiteral, useQueryStates } from "nuqs";
import { match } from "ts-pattern";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAdminDisputes } from "@/hooks/admin";
import { formatPrice } from "@/lib/utils";

const formatDate = (value: string | null) =>
  value ? new Date(value).toLocaleString("en-US") : "—";
/** The API's page range (`adminDisputesQuerySchema`): a hand-edited `?page` is clamped to it. */
const MAX_PAGE = 10_000;
const FILTERS = ["disputed", "attention"] as const;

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

function Rows() {
  return (
    <div className="flex flex-col gap-2">
      {Array.from({ length: 5 }).map((_, i) => (
        <Skeleton key={i} className="h-12 w-full" />
      ))}
    </div>
  );
}

/** Disputed payments by arbitration deadline; "Attention" lists swept ones. State lives in the URL. */
export function AdminDisputesTable() {
  return (
    <Card>
      <CardContent>
        {/* The page is prerendered: the URL-state reader must sit under a Suspense boundary. */}
        <Suspense fallback={<Rows />}>
          <DisputesContent />
        </Suspense>
      </CardContent>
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
    <div className="flex flex-col gap-4">
      <div className="flex gap-2">
        {FILTERS.map((f) => (
          <Button
            key={f}
            size="sm"
            variant={query.filter === f ? "solid" : "outline"}
            onClick={() => setQuery({ filter: f, page: 1 })}
          >
            {f === "disputed" ? "Disputed" : "Attention"}
          </Button>
        ))}
      </div>
      {match(disputes)
        .with({ isPending: true }, () => <Rows />)
        .with({ isError: true }, () => (
          <Alert action="negative">
            <AlertTitle>Could not load the disputes</AlertTitle>
          </Alert>
        ))
        .with({ isSuccess: true }, ({ data }) => {
          const { data: rows, total, pageSize } = data;
          const totalPages = Math.ceil(total / pageSize);

          if (rows.length === 0) {
            return (
              <Alert action="muted">
                <AlertTitle>
                  {total > 0
                    ? `No disputes on page ${page}`
                    : query.filter === "disputed"
                      ? "No disputes"
                      : "Nothing needs attention"}
                </AlertTitle>
                <AlertDescription>
                  {total > 0 && (
                    <Button variant="outline" size="sm" onClick={() => setQuery({ page: 1 })}>
                      Go to page 1
                    </Button>
                  )}
                </AlertDescription>
              </Alert>
            );
          }

          return (
            <>
              <div className="rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Merchant</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                      <TableHead className="text-right">Fee</TableHead>
                      <TableHead>Disputed</TableHead>
                      <TableHead>Deadline</TableHead>
                      <TableHead>Time left</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((row) => (
                      <TableRow key={row.id}>
                        <TableCell className="max-w-56">
                          <div className="flex flex-col">
                            <span className="truncate">{row.merchantName}</span>
                            <Link
                              href={`/admin/disputes/${row.id}`}
                              className="truncate font-mono text-xs text-muted-foreground hover:underline"
                            >
                              {row.id}
                            </Link>
                          </div>
                        </TableCell>
                        <TableCell className="text-right">{formatPrice(row.amount)}</TableCell>
                        <TableCell className="text-right">{formatPrice(row.fee)}</TableCell>
                        <TableCell>{formatDate(row.disputedAt)}</TableCell>
                        <TableCell>{formatDate(row.arbitrateBy)}</TableCell>
                        <TableCell>
                          {timeLeft(row.arbitrateBy)}{" "}
                          {row.flag && <Badge action="negative">Swept</Badge>}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button variant="outline" size="sm" asChild>
                            <Link href={`/admin/disputes/${row.id}`}>Open</Link>
                          </Button>
                        </TableCell>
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
