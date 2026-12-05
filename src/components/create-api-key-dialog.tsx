"use client";

import { useState } from "react";
import { Controller } from "react-hook-form";
import { toast } from "react-toastify";
import { CopyIcon, Plus } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { useCreateApiKey, useCreateApiKeyForm, type CreateApiKeyValues } from "@/hooks/api-keys";

/** Create a key; the secret is shown once, inside this dialog, and dropped when it closes. */
export function CreateApiKeyDialog() {
  const [open, setOpen] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const form = useCreateApiKeyForm();
  const create = useCreateApiKey();

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      setSecret(null);
      form.reset();
    }
  }

  async function onSubmit(values: CreateApiKeyValues) {
    const key = await create.mutateAsync(values).catch(() => null);
    if (key) setSecret(key.secret);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(secret!);
      toast.success("Key copied");
    } catch {
      toast.error("Failed to copy the key");
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button>
          <Plus /> Create key
        </Button>
      </DialogTrigger>
      <DialogContent>
        {secret ? (
          <>
            <DialogHeader>
              <DialogTitle>Your new API key</DialogTitle>
              <DialogDescription>Use it as a Bearer token on `/api/v1` requests.</DialogDescription>
            </DialogHeader>
            <Alert action="negative">
              <AlertTitle>You won&apos;t see it again</AlertTitle>
              <AlertDescription>
                Copy the key now and keep it on your server. We only store a hash of it.
              </AlertDescription>
            </Alert>
            <InputGroup>
              <InputGroupInput
                readOnly
                aria-label="API key"
                value={secret}
                className="font-mono text-xs"
              />
              <InputGroupButton onClick={copy} aria-label="Copy key">
                <CopyIcon />
              </InputGroupButton>
            </InputGroup>
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={form.handleSubmit(onSubmit)}>
            <DialogHeader>
              <DialogTitle>Create an API key</DialogTitle>
              <DialogDescription>
                Name it after the server or shop that will use it. You can keep up to 10 active
                keys.
              </DialogDescription>
            </DialogHeader>
            <Controller
              control={form.control}
              name="name"
              render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid} className="py-4">
                  <FieldLabel htmlFor="api-key-name">Name</FieldLabel>
                  <Input
                    {...field}
                    id="api-key-name"
                    aria-invalid={fieldState.invalid}
                    placeholder="Production server"
                    autoComplete="off"
                  />
                  {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                </Field>
              )}
            />
            <DialogFooter>
              <Button type="submit" disabled={create.isPending}>
                {create.isPending ? "Signing…" : "Sign and create"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
