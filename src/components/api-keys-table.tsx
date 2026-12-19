"use client";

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
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@tkstudio/design-system";
import { KeyRound } from "lucide-react";
import { match } from "ts-pattern";

import { CreateApiKeyDialog } from "@/components/create-api-key-dialog";
import { EmptyState } from "@/components/common/empty-state";
import { formatDateTime } from "@/components/common/format";
import { useApiKeysQuery, useRevokeApiKey, type ApiKeyRow } from "@/hooks/api-keys";

function RevokeButton({ apiKey }: { apiKey: ApiKeyRow }) {
  const revoke = useRevokeApiKey();
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="outline"
          action="negative"
          size="sm"
          loading={revoke.isPending}
          aria-label={`Revoke ${apiKey.name}`}
        >
          Revoke
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Revoke &ldquo;{apiKey.name}&rdquo;?</AlertDialogTitle>
          <AlertDialogDescription>
            Requests using this key stop working immediately. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="flex-col-reverse sm:flex-row">
          <AlertDialogCancel asChild>
            <Button variant="outline" action="muted">
              Cancel
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button action="negative" onClick={() => revoke.mutate(apiKey.id)}>
              Revoke key
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function Rows() {
  return (
    <div className="flex flex-col gap-3 p-4" aria-hidden>
      {Array.from({ length: 3 }).map((_, i) => (
        <div key={i} className="flex items-center gap-4">
          <Skeleton className="h-4 w-1/4" />
          <Skeleton className="h-4 w-1/5" />
          <Skeleton className="ml-auto h-5 w-16 rounded-full" />
        </div>
      ))}
    </div>
  );
}

/** The merchant's API keys with per-row revoke; the create button is in the page header. */
export function ApiKeysTable() {
  const query = useApiKeysQuery();

  return (
    <Card size="sm" className="gap-0 py-0">
      {match(query)
        .with({ isLoading: true }, () => <Rows />)
        .with({ isError: true }, () => (
          <div className="p-4">
            <Alert action="negative">
              <AlertTitle>Could not load your API keys</AlertTitle>
              <AlertDescription>
                <Button
                  size="sm"
                  variant="outline"
                  action="negative"
                  className="mt-2"
                  onClick={() => void query.refetch()}
                >
                  Try again
                </Button>
              </AlertDescription>
            </Alert>
          </div>
        ))
        .with({ data: [] }, () => (
          <EmptyState
            icon={<KeyRound aria-hidden />}
            title="No API keys yet"
            description="Create a key to let your server take payments."
            action={<CreateApiKeyDialog />}
          />
        ))
        .otherwise(({ data }) => (
          <Table aria-label="API keys" className="min-w-176">
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Name</TableHead>
                <TableHead>Key</TableHead>
                <TableHead>Created</TableHead>
                <TableHead>Last used</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="pr-4">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data?.map((key) => (
                <TableRow key={key.id}>
                  <TableCell className="pl-4 font-sans-medium text-foreground">
                    {key.name}
                  </TableCell>
                  <TableCell className="font-mono text-xs whitespace-nowrap">
                    {key.prefix}…
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">
                    {formatDateTime(key.createdAt)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">
                    {key.lastUsedAt ? formatDateTime(key.lastUsedAt) : "Never"}
                  </TableCell>
                  <TableCell>
                    {key.revokedAt ? (
                      <Badge variant="soft" action="muted">
                        Revoked
                      </Badge>
                    ) : (
                      <Badge variant="soft" action="positive">
                        Active
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell align="right" className="pr-4">
                    {!key.revokedAt && <RevokeButton apiKey={key} />}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ))}
    </Card>
  );
}
