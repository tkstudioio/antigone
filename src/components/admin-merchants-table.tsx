"use client";

import { Suspense } from "react";
import { parseAsInteger, useQueryStates } from "nuqs";
import { match } from "ts-pattern";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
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
import { useAdminMerchants, useSuspendMerchant } from "@/hooks/admin";
import type { AdminMerchantRow } from "@/lib/backend/query-admin-merchants";

const formatDate = (value: string) => new Date(value).toLocaleString("en-US");
/** The API's page range (`adminMerchantsQuerySchema`): a hand-edited `?page` is clamped to it. */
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

function SuspendButton({ merchant }: { merchant: AdminMerchantRow }) {
  const suspend = useSuspendMerchant();
  const suspended = merchant.suspendedAt !== null;
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="outline"
          action={suspended ? "primary" : "negative"}
          size="sm"
          disabled={suspend.isPending}
        >
          {suspended ? "Restore" : "Suspend"}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {suspended ? "Restore" : "Suspend"} &ldquo;{merchant.displayName}&rdquo;?
          </AlertDialogTitle>
          <AlertDialogDescription>
            {suspended
              ? "The merchant can create payments through the API again."
              : "The merchant can no longer create payments through the API. Existing payments are not affected."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            action={suspended ? "primary" : "negative"}
            onClick={() => suspend.mutate({ pubkey: merchant.pubkey, suspended: !suspended })}
          >
            Sign and {suspended ? "restore" : "suspend"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Every merchant, newest first, with suspend and restore; `?page` lives in the URL. */
export function AdminMerchantsTable() {
  return (
    <Card>
      <CardContent>
        {/* The page is prerendered: the URL-state reader must sit under a Suspense boundary. */}
        <Suspense fallback={<Rows />}>
          <MerchantsContent />
        </Suspense>
      </CardContent>
    </Card>
  );
}

function MerchantsContent() {
  const [query, setQuery] = useQueryStates({ page: parseAsInteger.withDefault(1) });
  const page = Math.min(MAX_PAGE, Math.max(1, query.page));
  const merchants = useAdminMerchants(page);

  return match(merchants)
    .with({ isPending: true }, () => <Rows />)
    .with({ isError: true }, () => (
      <Alert action="negative">
        <AlertTitle>Could not load the merchants</AlertTitle>
      </Alert>
    ))
    .with({ isSuccess: true }, ({ data }) => {
      const { data: rows, total, pageSize } = data;
      const totalPages = Math.ceil(total / pageSize);

      if (rows.length === 0) {
        return (
          <Alert action="muted">
            <AlertTitle>{total > 0 ? `No merchants on page ${page}` : "No merchants"}</AlertTitle>
            <AlertDescription>
              {total > 0 ? (
                <Button variant="outline" size="sm" onClick={() => setQuery({ page: 1 })}>
                  Go to page 1
                </Button>
              ) : (
                "Merchants appear here once they save their payout settings."
              )}
            </AlertDescription>
          </Alert>
        );
      }

      return (
        <div className="flex flex-col gap-4">
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Merchant</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Payments</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.pubkey}>
                    <TableCell className="max-w-72">
                      <div className="flex flex-col">
                        <span className="truncate">{row.displayName}</span>
                        <span className="truncate font-mono text-xs text-muted-foreground">
                          {row.pubkey}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell>
                      {row.suspendedAt ? (
                        <Badge action="negative">Suspended</Badge>
                      ) : (
                        <Badge action="positive">Active</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-right">{row.paymentCount}</TableCell>
                    <TableCell>{formatDate(row.createdAt)}</TableCell>
                    <TableCell className="text-right">
                      <SuspendButton merchant={row} />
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
        </div>
      );
    })
    .otherwise(() => null);
}
