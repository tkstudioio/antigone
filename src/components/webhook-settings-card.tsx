"use client";

import { useState } from "react";
import { Controller } from "react-hook-form";
import { toast } from "react-toastify";
import { CopyIcon, Eye, EyeOff } from "lucide-react";

import { SettingsIntegrityBanner } from "@/components/settings-integrity-banner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useMerchantSettings,
  useRevealWebhookSecret,
  useRotateWebhookSecret,
  useSaveMerchantSettings,
  useWebhookForm,
  type WebhookFormValues,
} from "@/hooks/merchant";

function WebhookSecret({ hasSecret }: { hasSecret: boolean }) {
  const [secret, setSecret] = useState<string | null>(null);
  const reveal = useRevealWebhookSecret();
  const rotate = useRotateWebhookSecret();

  if (!hasSecret) return null;

  async function toggle() {
    if (secret) return setSecret(null);
    setSecret((await reveal.mutateAsync()) ?? null);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(secret!);
      toast.success("Secret copied");
    } catch {
      toast.error("Failed to copy the secret");
    }
  }

  return (
    <Field>
      <FieldLabel htmlFor="webhook-secret">Signing secret</FieldLabel>
      <InputGroup>
        <InputGroupInput
          id="webhook-secret"
          readOnly
          type={secret ? "text" : "password"}
          value={secret ?? "whsec_••••••••••••••••"}
          className="font-mono text-xs"
        />
        {secret && (
          <InputGroupButton onClick={copy} aria-label="Copy secret">
            <CopyIcon />
          </InputGroupButton>
        )}
        <InputGroupButton
          onClick={toggle}
          disabled={reveal.isPending}
          aria-label={secret ? "Hide secret" : "Reveal secret"}
        >
          {secret ? <EyeOff /> : <Eye />}
        </InputGroupButton>
      </InputGroup>
      <FieldDescription>Use it to verify the signature of each webhook delivery.</FieldDescription>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-fit"
        disabled={rotate.isPending}
        onClick={async () => {
          await rotate.mutateAsync().catch(() => undefined);
          setSecret(null);
        }}
      >
        {rotate.isPending ? "Signing…" : "Rotate secret"}
      </Button>
    </Field>
  );
}

/** Webhook URL editing plus the signing secret (reveal and rotate). */
export function WebhookSettingsCard() {
  const { query, merchant, current, view } = useMerchantSettings();
  const form = useWebhookForm(current);
  const save = useSaveMerchantSettings();

  if (query.isLoading) return <Skeleton className="h-72 w-full" />;
  if (query.isError) {
    return (
      <Alert action="negative">
        <AlertTitle>Could not load your settings</AlertTitle>
      </Alert>
    );
  }

  if (view?.status === "unverified") {
    return (
      <>
        <SettingsIntegrityBanner view={view} />
        <Alert action="muted">
          <AlertTitle>Re-enter your settings first</AlertTitle>
          <AlertDescription>
            Open Settings and sign your payout address again, then come back to set the webhook.
          </AlertDescription>
        </Alert>
      </>
    );
  }

  if (!current) {
    return (
      <Alert action="muted">
        <AlertTitle>Set a payout address first</AlertTitle>
        <AlertDescription>
          Webhooks are saved together with your business settings. Add your payout address in
          Settings, then come back here.
        </AlertDescription>
      </Alert>
    );
  }

  const onSubmit = ({ webhookUrl }: WebhookFormValues) =>
    save.mutate({ ...current, webhookUrl: webhookUrl === "" ? null : webhookUrl });

  return (
    <>
      {view?.status === "mismatch" && <SettingsIntegrityBanner view={view} />}
      <Card>
        <CardHeader>
          <CardTitle>Webhook</CardTitle>
          <CardDescription>
            We call this URL when a payment changes state. Leave it empty to turn webhooks off.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form id="webhook-settings" onSubmit={form.handleSubmit(onSubmit)}>
            <FieldGroup>
              <Controller
                control={form.control}
                name="webhookUrl"
                render={({ field, fieldState }) => (
                  <Field data-invalid={fieldState.invalid}>
                    <FieldLabel htmlFor="webhook-url">Endpoint URL</FieldLabel>
                    <Input
                      {...field}
                      id="webhook-url"
                      aria-invalid={fieldState.invalid}
                      placeholder="https://shop.example/hooks/antigone"
                      autoComplete="off"
                      spellCheck={false}
                    />
                    {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                  </Field>
                )}
              />
              <WebhookSecret hasSecret={merchant?.hasWebhookSecret ?? false} />
            </FieldGroup>
          </form>
        </CardContent>
        <CardFooter>
          <Button type="submit" form="webhook-settings" disabled={save.isPending}>
            {save.isPending ? "Signing…" : "Sign and save"}
          </Button>
        </CardFooter>
      </Card>
    </>
  );
}
