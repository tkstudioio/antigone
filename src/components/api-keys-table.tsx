"use client";

import { match } from "ts-pattern";

import { CreateApiKeyDialog } from "@/components/create-api-key-dialog";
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
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useApiKeysQuery, useRevokeApiKey, type ApiKeyRow } from "@/hooks/api-keys";

const formatDate = (value: string | null) =>
  value ? new Date(value).toLocaleString("en-US") : "—";

function RevokeButton({ apiKey }: { apiKey: ApiKeyRow }) {
  const revoke = useRevokeApiKey();
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="outline" action="negative" size="sm" disabled={revoke.isPending}>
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
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction action="negative" onClick={() => revoke.mutate(apiKey.id)}>
            Sign and revoke
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The merchant's API keys with the create dialog and per-row revoke. */
export function ApiKeysTable() {
  const query = useApiKeysQuery();

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <CreateApiKeyDialog />
      </div>
      {match(query)
        .with({ isLoading: true }, () => <Skeleton className="h-40 w-full" />)
        .with({ isError: true }, () => (
          <Alert action="negative">
            <AlertTitle>Could not load your API keys</AlertTitle>
          </Alert>
        ))
        .with({ data: [] }, () => (
          <Alert action="muted">
            <AlertTitle>No API keys yet</AlertTitle>
            <AlertDescription>
              Create a key to call the payments API from your server.
            </AlertDescription>
          </Alert>
        ))
        .otherwise(({ data }) => (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Key</TableHead>
                <TableHead>Created</TableHead>
                <TableHead>Last used</TableHead>
                <TableHead>Status</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data?.map((key) => (
                <TableRow key={key.id}>
                  <TableCell>{key.name}</TableCell>
                  <TableCell className="font-mono text-xs">{key.prefix}…</TableCell>
                  <TableCell>{formatDate(key.createdAt)}</TableCell>
                  <TableCell>{formatDate(key.lastUsedAt)}</TableCell>
                  <TableCell>
                    {key.revokedAt ? (
                      <Badge action="muted">Revoked</Badge>
                    ) : (
                      <Badge action="positive">Active</Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    {!key.revokedAt && <RevokeButton apiKey={key} />}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ))}
    </div>
  );
}
