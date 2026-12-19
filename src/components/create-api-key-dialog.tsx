"use client";

import { useState } from "react";
import Link from "next/link";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  toast,
} from "@tkstudio/design-system";
import { Check, Copy, Plus } from "lucide-react";
import { Controller } from "react-hook-form";

import { useCreateApiKey, useCreateApiKeyForm, type CreateApiKeyValues } from "@/hooks/api-keys";

/** A ready-to-paste request that creates a test payment with the new key (see the quickstart). */
function curlExample(origin: string, secret: string): string {
  return [
    `curl -X POST "${origin}/api/v1/payments" \\`,
    `  -H "Authorization: Bearer ${secret}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -H "Idempotency-Key: test-1" \\`,
    `  -d '{`,
    `    "amount": 25000,`,
    `    "reference": "test-1",`,
    `    "description": "Test payment",`,
    `    "successUrl": "https://your-shop.example/thanks",`,
    `    "cancelUrl": "https://your-shop.example/cart"`,
    `  }'`,
  ].join("\n");
}

/**
 * Create a key; the secret is shown once, inside this dialog, with a request to try it. It is
 * dropped when the dialog closes, so closing before it was copied asks first.
 */
export function CreateApiKeyDialog() {
  const [open, setOpen] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const form = useCreateApiKeyForm();
  const create = useCreateApiKey();

  function close() {
    setConfirmClose(false);
    setOpen(false);
    setSecret(null);
    setCopied(false);
    form.reset();
  }

  function onOpenChange(next: boolean) {
    if (next) return setOpen(true);
    // The secret exists only here: do not lose it by accident.
    if (secret && !copied) return setConfirmClose(true);
    close();
  }

  async function copy(text: string, message: string, isKey: boolean) {
    try {
      await navigator.clipboard.writeText(text);
      if (isKey) setCopied(true);
      toast.success(message);
    } catch {
      toast.error("Could not copy to the clipboard");
    }
  }

  async function onSubmit(values: CreateApiKeyValues) {
    const key = await create.mutateAsync(values).catch(() => null);
    if (key) setSecret(key.secret);
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogTrigger asChild>
          <Button>
            <Plus /> Create key
          </Button>
        </DialogTrigger>
        <DialogContent className="sm:max-w-xl">
          {secret ? (
            <div className="flex min-w-0 flex-col gap-5">
              <DialogHeader>
                <DialogTitle>Copy your key now</DialogTitle>
                <DialogDescription>
                  It is shown only once; we keep just a fingerprint of it.
                </DialogDescription>
              </DialogHeader>
              <InputGroup>
                <InputGroupInput readOnly mono aria-label="API key" value={secret} />
                <InputGroupAddon>
                  <Button
                    type="button"
                    size="sm"
                    variant={copied ? "ghost" : "solid"}
                    action={copied ? "positive" : "primary"}
                    onClick={() => void copy(secret, "Key copied", true)}
                  >
                    {copied ? <Check /> : <Copy />}
                    {copied ? "Copied" : "Copy key"}
                  </Button>
                </InputGroupAddon>
              </InputGroup>
              <div className="flex min-w-0 flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-sans-medium text-foreground">
                    Try it: create a test payment
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    action="muted"
                    onClick={() =>
                      void copy(
                        curlExample(window.location.origin, secret),
                        "Request copied",
                        // The request carries the key, so copying it counts as saving the key.
                        true
                      )
                    }
                  >
                    <Copy />
                    Copy
                  </Button>
                </div>
                <pre className="max-h-56 overflow-auto rounded-md bg-muted p-3 font-mono text-xs text-foreground">
                  {curlExample(window.location.origin, secret)}
                </pre>
              </div>
              <DialogFooter className="items-center sm:justify-between">
                <Button asChild variant="link" action="muted" className="-ml-3">
                  <Link href="/docs/quickstart" target="_blank" rel="noopener noreferrer">
                    Read the docs
                  </Link>
                </Button>
                <Button onClick={() => onOpenChange(false)}>Done</Button>
              </DialogFooter>
            </div>
          ) : (
            <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-6">
              <DialogHeader>
                <DialogTitle>Create an API key</DialogTitle>
                <DialogDescription>
                  One key per server or shop, so you can revoke it on its own.
                </DialogDescription>
              </DialogHeader>
              <Controller
                control={form.control}
                name="name"
                render={({ field, fieldState }) => (
                  <Field invalid={fieldState.invalid}>
                    <FieldLabel>Name</FieldLabel>
                    <Input {...field} placeholder="Production server" autoComplete="off" />
                    <FieldDescription>Only you see it. Up to 10 active keys.</FieldDescription>
                    {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                  </Field>
                )}
              />
              <DialogFooter className="flex-col-reverse sm:flex-row">
                <DialogClose asChild>
                  <Button type="button" variant="outline" action="muted">
                    Cancel
                  </Button>
                </DialogClose>
                <Button type="submit" loading={create.isPending}>
                  Create key
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
      <AlertDialog open={confirmClose} onOpenChange={setConfirmClose}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Close without copying the key?</AlertDialogTitle>
            <AlertDialogDescription>
              You won&apos;t be able to see it again. You would have to create a new key.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-col-reverse sm:flex-row">
            <AlertDialogAction asChild>
              <Button variant="outline" action="negative" onClick={close}>
                Close anyway
              </Button>
            </AlertDialogAction>
            <AlertDialogCancel asChild>
              <Button onClick={() => secret && void copy(secret, "Key copied", true)}>
                Copy key
              </Button>
            </AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
