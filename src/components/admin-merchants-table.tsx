"use client";

import { Suspense } from "react";
import { Store } from "lucide-react";
import { parseAsInteger, useQueryStates } from "nuqs";
import { match } from "ts-pattern";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  AlertTitle,
  Badge,
  Button,
  Card,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@tkstudio/design-system";

import { CopyText } from "@/components/common/copy-text";
import { DataPagination } from "@/components/common/data-pagination";
import { EmptyState } from "@/components/common/empty-state";
import { TableSkeleton } from "@/components/common/table-skeleton";
import { Identicon } from "@/components/identicon";
import { formatDateTime } from "@/components/common/format";
import { useAdminMerchants, useSuspendMerchant } from "@/hooks/admin";
import type { AdminMerchantRow } from "@/lib/backend/query-admin-merchants";

/** The API's page range (`adminMerchantsQuerySchema`): a hand-edited `?page` is clamped to it. */
const MAX_PAGE = 10_000;

function SuspendButton({ merchant }: { merchant: AdminMerchantRow }) {
  const suspend = useSuspendMerchant();
  const suspended = merchant.suspendedAt !== null;
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="outline"
          action={suspended ? "muted" : "negative"}
          size="sm"
          loading={suspend.isPending}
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
              : "The merchant can no longer create payments through the API. Existing payments are not affected."}{" "}
            This change is signed with your key.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" action="muted">
              Cancel
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button
              action={suspended ? "primary" : "negative"}
              onClick={() => suspend.mutate({ pubkey: merchant.pubkey, suspended: !suspended })}
            >
              Sign and {suspended ? "restore" : "suspend"}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Every merchant, newest first, with suspend and restore; `?page` lives in the URL. */
export function AdminMerchantsTable() {
  return (
    <Card size="sm" className="gap-0 py-0">
      {/* The page is prerendered: the URL-state reader must sit under a Suspense boundary. */}
      <Suspense fallback={<TableSkeleton />}>
        <MerchantsContent />
      </Suspense>
    </Card>
  );
}

function MerchantsContent() {
  const [query, setQuery] = useQueryStates({ page: parseAsInteger.withDefault(1) });
  const page = Math.min(MAX_PAGE, Math.max(1, query.page));
  const merchants = useAdminMerchants(page);

  return match(merchants)
    .with({ isPending: true }, () => <TableSkeleton />)
    .with({ isError: true }, () => (
      <div className="p-5">
        <Alert action="negative">
          <AlertTitle>Could not load the merchants</AlertTitle>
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
            icon={<Store />}
            title={`No merchants on page ${page}`}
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
        ) : (
          <EmptyState
            icon={<Store />}
            title="No merchants yet"
            description="Merchants appear here once they save their payout settings."
          />
        );
      }

      return (
        <>
          <Table aria-label="Merchants">
            <TableHeader>
              <TableRow>
                <TableHead className="pl-5">Merchant</TableHead>
                <TableHead>Payout address</TableHead>
                <TableHead align="right">Payments</TableHead>
                <TableHead>Created</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="pr-5">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.pubkey}>
                  <TableCell className="max-w-64 pl-5">
                    <div className="flex items-center gap-3">
                      <Identicon value={row.pubkey} size={32} />
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate font-sans-medium text-foreground">
                          {row.displayName}
                        </span>
                        <CopyText value={row.pubkey} label="public key" className="max-w-44" />
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="max-w-48">
                    <CopyText value={row.payoutAddress} label="payout address" />
                  </TableCell>
                  <TableCell align="right" className="tabular-nums">
                    {row.paymentCount}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">
                    {formatDateTime(row.createdAt)}
                  </TableCell>
                  <TableCell>
                    {row.suspendedAt ? (
                      <Badge variant="soft" action="negative">
                        Suspended
                      </Badge>
                    ) : (
                      <Badge variant="soft" action="positive">
                        Active
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="pr-5 text-right">
                    <SuspendButton merchant={row} />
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
    .otherwise(() => null);
}
