"use client";

import { Suspense } from "react";
import Link from "next/link";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  type BadgeAction,
} from "@tkstudio/design-system";
import { Webhook } from "lucide-react";
import { parseAsInteger, useQueryStates } from "nuqs";
import { match } from "ts-pattern";

import { DataPagination } from "@/components/common/data-pagination";
import { EmptyState } from "@/components/common/empty-state";
import { formatDateTime } from "@/components/common/format";
import { useWebhookDeliveries, type WebhookDeliveryRow } from "@/hooks/merchant";

const STATUS: Record<WebhookDeliveryRow["status"], { label: string; action: BadgeAction }> = {
  pending: { label: "Pending", action: "warning" },
  delivered: { label: "Delivered", action: "positive" },
  failed: { label: "Failed", action: "negative" },
  no_endpoint: { label: "No endpoint", action: "muted" },
};

/** What the last attempt got back: the HTTP status, or the error (timeout, network, redirect). */
function lastResponse(row: WebhookDeliveryRow): string {
  if (row.lastAttemptAt === null) return "—";
  const parts = [row.lastHttpStatus === null ? null : `HTTP ${row.lastHttpStatus}`, row.lastError];
  return parts.filter(Boolean).join(" · ") || "—";
}

/** Loading placeholder. */
function Rows() {
  return (
    <div className="flex flex-col gap-3 p-4" aria-hidden>
      {Array.from({ length: 5 }).map((_, i) => (
        <div key={i} className="flex items-center gap-4">
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
          <Skeleton className="h-5 w-20 rounded-full" />
        </div>
      ))}
    </div>
  );
}

/** The merchant's webhook events with their delivery state, newest first, paginated by `?page`. */
export function WebhookDeliveriesTable() {
  return (
    <Card size="sm" className="gap-0 pb-0">
      <CardHeader className="pb-4">
        <CardTitle>Deliveries</CardTitle>
        <CardDescription>
          Failed events are retried up to 6 times.{" "}
          <Link href="/docs/webhooks#delivery-and-retries" className="underline underline-offset-4">
            How retries work
          </Link>
        </CardDescription>
      </CardHeader>
      {/* The page is prerendered: the `?page` reader must sit under a Suspense boundary. */}
      <Suspense fallback={<Rows />}>
        <DeliveriesContent />
      </Suspense>
    </Card>
  );
}

function DeliveriesContent() {
  const [query, setQuery] = useQueryStates({ page: parseAsInteger.withDefault(1) });
  const deliveries = useWebhookDeliveries({ page: query.page });

  return match(deliveries)
    .with({ isPending: true }, () => <Rows />)
    .with({ isError: true }, () => (
      <div className="p-4">
        <Alert action="negative">
          <AlertTitle>Could not load the webhook deliveries</AlertTitle>
          <AlertDescription>
            <Button
              size="sm"
              variant="outline"
              action="negative"
              className="mt-2"
              onClick={() => void deliveries.refetch()}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      </div>
    ))
    .with({ isSuccess: true }, ({ data }) => {
      const { data: rows, total, pageSize } = data;
      const totalPages = Math.ceil(total / pageSize);

      if (rows.length === 0) {
        return (
          <div className="border-t border-border">
            <EmptyState
              icon={<Webhook aria-hidden />}
              title="No webhook events yet"
              description="An event is recorded each time one of your payments changes status."
            />
          </div>
        );
      }

      return (
        <>
          <Table aria-label="Webhook deliveries" className="min-w-208 border-t border-border">
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Event</TableHead>
                <TableHead>Payment</TableHead>
                <TableHead>Status</TableHead>
                <TableHead align="right">Attempts</TableHead>
                <TableHead>Last response</TableHead>
                <TableHead className="pr-4">Next attempt</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="pl-4">
                    <div className="flex flex-col">
                      <span className="font-sans-medium text-foreground">{row.type}</span>
                      <span className="text-xs text-muted-foreground">
                        {formatDateTime(row.createdAt)}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="font-mono text-xs whitespace-nowrap">
                    <Link
                      href={`/payments/${row.paymentId}`}
                      className="underline-offset-4 hover:underline"
                    >
                      {row.paymentId}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <Badge variant="soft" action={STATUS[row.status].action}>
                      {STATUS[row.status].label}
                    </Badge>
                  </TableCell>
                  <TableCell align="right" className="tabular-nums">
                    {row.attempts.toLocaleString("en-US")}
                  </TableCell>
                  <TableCell
                    className="max-w-64 truncate text-muted-foreground"
                    title={lastResponse(row)}
                  >
                    {lastResponse(row)}
                  </TableCell>
                  <TableCell className="pr-4 whitespace-nowrap text-muted-foreground">
                    {formatDateTime(row.status === "pending" ? row.nextAttemptAt : null)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <DataPagination
            page={query.page}
            totalPages={totalPages}
            total={total}
            noun={["event", "events"]}
            onPageChange={(next) => setQuery({ page: next })}
          />
        </>
      );
    })
    .otherwise(() => null);
}
