"use client";

import Link from "next/link";
import { Button, Field, FieldError, FieldLabel, Input, Skeleton } from "@tkstudio/design-system";
import { Wallet } from "lucide-react";

import type { useQuickSetup } from "@/hooks/payments";

/**
 * The two decisions of a first payment, already made for the merchant: the business name (the
 * username, editable in place) and where the money goes (the built-in wallet, with a quiet way to
 * change it in Settings). Shared by the dashboard's first-run card and the New payment dialog.
 */
export function QuickSetupFields({ setup }: { setup: ReturnType<typeof useQuickSetup> }) {
  return (
    <div className="flex flex-col gap-4">
      <Field invalid={setup.nameError !== null}>
        <FieldLabel>Business name</FieldLabel>
        <Input
          value={setup.displayName}
          onChange={(e) => setup.setDisplayName(e.target.value)}
          placeholder="Acme Coffee"
          autoComplete="off"
          maxLength={64}
        />
        {setup.nameError && <FieldError errors={[{ message: setup.nameError }]} />}
      </Field>

      <div className="flex items-center gap-3 rounded-md border border-border bg-muted px-3 py-2.5">
        <span
          aria-hidden
          className="flex size-8 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground [&_svg]:size-4"
        >
          <Wallet />
        </span>
        {setup.addressLoading ? (
          <div className="flex flex-1 flex-col gap-1.5" aria-label="Preparing your wallet">
            <Skeleton className="h-3.5 w-44" />
            <Skeleton className="h-3 w-24" />
          </div>
        ) : setup.addressFailed ? (
          <p className="flex-1 text-sm text-muted-foreground">
            We could not reach your wallet.{" "}
            <Button
              type="button"
              variant="link"
              action="primary"
              size="sm"
              className="h-auto p-0"
              onClick={setup.retryAddress}
            >
              Try again
            </Button>
          </p>
        ) : setup.locked ? (
          <p className="flex-1 text-sm text-muted-foreground">
            Unlock your account to choose where you get paid.
          </p>
        ) : (
          <>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="text-sm font-sans-medium text-foreground">
                Paid into your Antigone wallet
              </span>
              <span className="text-xs text-muted-foreground">Every payment arrives here</span>
            </div>
            <Button variant="link" action="muted" size="sm" asChild>
              <Link href="/settings">Change</Link>
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
