"use client";

import { Suspense } from "react";
import { parseAsInteger, useQueryStates } from "nuqs";
import { match } from "ts-pattern";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge, type BadgeStyle } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useWebhookDeliveries, type WebhookDeliveryRow } from "@/hooks/merchant";

const STATUS: Record<WebhookDeliveryRow["status"], { label: string; badge: BadgeStyle }> = {
  pending: { label: "Pending", badge: { action: "muted", variant: "outline" } },
  delivered: { label: "Delivered", badge: { action: "positive", variant: "solid" } },
  failed: { label: "Failed", badge: { action: "negative", variant: "solid" } },
  no_endpoint: { label: "No endpoint", badge: { action: "muted", variant: "solid" } },
};

const formatDate = (value: string | null) =>
  value ? new Date(value).toLocaleString("en-US") : "—";

/** What the last attempt got back: the HTTP status, or the error (timeout, network, redirect). */
function lastResponse(row: WebhookDeliveryRow): string {
  if (row.lastAttemptAt === null) return "—";
  const parts = [row.lastHttpStatus === null ? null : `HTTP ${row.lastHttpStatus}`, row.lastError];
  return parts.filter(Boolean).join(" · ") || "—";
}

/** Loading placeholder. */
function Rows() {
  return (
    <div className="flex flex-col gap-2">
      {Array.from({ length: 5 }).map((_, i) => (
        <Skeleton key={i} className="h-12 w-full" />
      ))}
    </div>
  );
}

/** The merchant's webhook events with their delivery state, newest first, paginated by `?page`. */
export function WebhookDeliveriesTable() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Deliveries</CardTitle>
        <CardDescription>
          Every payment event, with its delivery attempts. Events are sent by a job that runs every
          15 minutes; a failed event is tried up to 6 times, waiting at least 1 minute, 5 minutes,
          30 minutes, 2 hours and 12 hours between attempts (each attempt goes out at the next run
          after its wait).
        </CardDescription>
      </CardHeader>
      <CardContent>
        {/* The page is prerendered: the `?page` reader must sit under a Suspense boundary. */}
        <Suspense fallback={<Rows />}>
          <DeliveriesContent />
        </Suspense>
      </CardContent>
    </Card>
  );
}

function DeliveriesContent() {
  const [query, setQuery] = useQueryStates({ page: parseAsInteger.withDefault(1) });
  const deliveries = useWebhookDeliveries({ page: query.page });

  return match(deliveries)
    .with({ isPending: true }, () => <Rows />)
    .with({ isError: true }, () => (
      <Alert action="negative">
        <AlertTitle>Could not load the webhook deliveries</AlertTitle>
      </Alert>
    ))
    .with({ isSuccess: true }, ({ data }) => {
      const { data: rows, total, pageSize } = data;
      const totalPages = Math.ceil(total / pageSize);

      if (rows.length === 0) {
        return (
          <Alert action="muted">
            <AlertTitle>No webhook events yet</AlertTitle>
            <AlertDescription>
              An event is recorded each time one of your payments changes status.
            </AlertDescription>
          </Alert>
        );
      }

      return (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">
            {total.toLocaleString("en-US")} {total === 1 ? "event" : "events"}
          </p>
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Event</TableHead>
                  <TableHead>Payment</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Attempts</TableHead>
                  <TableHead>Last response</TableHead>
                  <TableHead>Next attempt</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell>
                      <div className="flex flex-col">
                        <span>{row.type}</span>
                        <span className="font-mono text-xs text-muted-foreground">{row.id}</span>
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{row.paymentId}</TableCell>
                    <TableCell>{formatDate(row.createdAt)}</TableCell>
                    <TableCell>
                      <Badge {...STATUS[row.status].badge}>{STATUS[row.status].label}</Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      {row.attempts.toLocaleString("en-US")}
                    </TableCell>
                    <TableCell className="max-w-64 truncate" title={lastResponse(row)}>
                      {lastResponse(row)}
                    </TableCell>
                    <TableCell>
                      {formatDate(row.status === "pending" ? row.nextAttemptAt : null)}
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
                disabled={query.page <= 1}
                onClick={() => setQuery({ page: query.page - 1 })}
              >
                Previous
              </Button>
              <span className="text-sm text-muted-foreground">
                {query.page} / {totalPages}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={query.page >= totalPages}
                onClick={() => setQuery({ page: query.page + 1 })}
              >
                Next
              </Button>
            </div>
          )}
        </div>
      );
    })
    .otherwise(() => null);
}
