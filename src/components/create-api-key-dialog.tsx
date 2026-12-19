"use client";

import { useState } from "react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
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
} from "@tkstudio/design-system";
import { Plus, TriangleAlert } from "lucide-react";
import { Controller } from "react-hook-form";

import { CopyButton } from "@/components/common/copy-button";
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button>
          <Plus /> Create key
        </Button>
      </DialogTrigger>
      <DialogContent>
        {secret ? (
          <div className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>Your new API key</DialogTitle>
              <DialogDescription>
                Use it as a Bearer token on <span className="font-mono">/api/v1</span> requests.
              </DialogDescription>
            </DialogHeader>
            <Alert action="warning" icon={<TriangleAlert />}>
              <AlertTitle>You won&apos;t see it again</AlertTitle>
              <AlertDescription>
                Copy the key now and keep it on your server. We only store a hash of it.
              </AlertDescription>
            </Alert>
            <InputGroup>
              <InputGroupInput readOnly mono aria-label="API key" value={secret} />
              <InputGroupAddon>
                <CopyButton value={secret} label="Copy key" successText="Key copied" />
              </InputGroupAddon>
            </InputGroup>
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-6">
            <DialogHeader>
              <DialogTitle>Create an API key</DialogTitle>
              <DialogDescription>
                A key lets one server create and read payments. You can keep up to 10 active keys.
              </DialogDescription>
            </DialogHeader>
            <Controller
              control={form.control}
              name="name"
              render={({ field, fieldState }) => (
                <Field invalid={fieldState.invalid}>
                  <FieldLabel>Name</FieldLabel>
                  <Input {...field} placeholder="Production server" autoComplete="off" />
                  <FieldDescription>
                    Name it after the server or shop that will use it.
                  </FieldDescription>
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
                Sign and create
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
