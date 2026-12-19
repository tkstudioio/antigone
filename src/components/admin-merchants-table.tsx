"use client";

import { Suspense, useEffect, useState } from "react";
import { Search, Store } from "lucide-react";
import { parseAsInteger, parseAsString, useQueryStates } from "nuqs";
import { useDebounceValue } from "usehooks-ts";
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
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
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
import { useAdminMerchantSearch, useAdminMerchants, useSuspendMerchant } from "@/hooks/admin";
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
            You can undo it at any time.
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
              {suspended ? "Restore merchant" : "Suspend merchant"}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Every merchant, newest first, with search and suspend / restore; `?page` and `?search` live in the URL. */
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
  const [query, setQuery] = useQueryStates({
    page: parseAsInteger.withDefault(1),
    search: parseAsString.withDefault(""),
  });
  const [inputValue, setInputValue] = useState(query.search);
  const [debouncedInput] = useDebounceValue(inputValue, 300);
  useEffect(() => {
    if (debouncedInput === query.search) return;
    void setQuery({ search: debouncedInput || null, page: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedInput]);

  const page = Math.min(MAX_PAGE, Math.max(1, query.page));
  const searching = query.search.trim() !== "";

  return (
    <>
      <div className="border-b border-border p-4">
        <InputGroup className="sm:max-w-sm">
          <InputGroupAddon>
            <Search aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            aria-label="Search merchants"
            placeholder="Search by name, key or address"
            autoComplete="off"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
          />
        </InputGroup>
      </div>
      {searching ? (
        <SearchResults search={query.search} />
      ) : (
        <PagedMerchants page={page} onPageChange={(p) => void setQuery({ page: p })} />
      )}
    </>
  );
}

/** Matches over every merchant: the API has no search, so the pages are read and filtered here. */
function SearchResults({ search }: { search: string }) {
  const results = useAdminMerchantSearch(search);
  return match(results)
    .with({ isPending: true }, () => <TableSkeleton />)
    .with({ isError: true }, () => <LoadError />)
    .with({ isSuccess: true }, ({ data }) =>
      data.length === 0 ? (
        <EmptyState
          icon={<Search />}
          title="No merchant matches"
          description="Try a different name, public key or payout address."
        />
      ) : (
        <MerchantRows rows={data} />
      )
    )
    .otherwise(() => null);
}

function LoadError() {
  return (
    <div className="p-5">
      <Alert action="negative">
        <AlertTitle>Could not load the merchants</AlertTitle>
        <AlertDescription>Reload the page to try again.</AlertDescription>
      </Alert>
    </div>
  );
}

function PagedMerchants({
  page,
  onPageChange,
}: {
  page: number;
  onPageChange: (p: number) => void;
}) {
  const merchants = useAdminMerchants(page);

  return match(merchants)
    .with({ isPending: true }, () => <TableSkeleton />)
    .with({ isError: true }, () => <LoadError />)
    .with({ isSuccess: true }, ({ data }) => {
      const { data: rows, total, pageSize } = data;
      const totalPages = Math.ceil(total / pageSize);

      if (rows.length === 0) {
        return total > 0 ? (
          <EmptyState
            icon={<Store />}
            title={`No merchants on page ${page}`}
            action={
              <Button variant="outline" action="muted" size="sm" onClick={() => onPageChange(1)}>
                Go to page 1
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={<Store />}
            title="No merchants yet"
            description="Merchants appear here once they save their settings."
          />
        );
      }

      return (
        <>
          <MerchantRows rows={rows} />
          <DataPagination
            page={page}
            totalPages={totalPages}
            hideOnSinglePage
            onPageChange={onPageChange}
          />
        </>
      );
    })
    .otherwise(() => null);
}

function MerchantRows({ rows }: { rows: AdminMerchantRow[] }) {
  return (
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
  );
}
