"use client";

import { useState } from "react";
import Link from "next/link";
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
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Separator,
  Skeleton,
} from "@tkstudio/design-system";
import { ArrowRight, Eye, EyeOff, KeyRound, RefreshCw } from "lucide-react";
import { Controller } from "react-hook-form";

import { CopyButton } from "@/components/common/copy-button";
import { SettingsIntegrityBanner } from "@/components/settings-integrity-banner";
import {
  useMerchantSettings,
  useRevealWebhookSecret,
  useRotateWebhookSecret,
  useSaveMerchantWebhook,
  useWebhookForm,
  type WebhookFormValues,
} from "@/hooks/merchant";
import { WEBHOOK_FIELD_LABELS } from "@/lib/merchant/settings";

/** The signing secret inside the endpoint block: hidden until revealed, rotatable. */
function SecretRow() {
  const [secret, setSecret] = useState<string | null>(null);
  const reveal = useRevealWebhookSecret();
  const rotate = useRotateWebhookSecret();

  async function toggle() {
    if (secret) return setSecret(null);
    setSecret((await reveal.mutateAsync()) ?? null);
  }

  return (
    <Field>
      <FieldLabel>Signing secret</FieldLabel>
      <InputGroup>
        <InputGroupInput
          readOnly
          mono
          type={secret ? "text" : "password"}
          value={secret ?? "whsec_••••••••••••••••"}
        />
        <InputGroupAddon>
          {secret && <CopyButton value={secret} label="Copy secret" successText="Secret copied" />}
          <Button
            type="button"
            variant="ghost"
            action="muted"
            size="icon-sm"
            loading={reveal.isPending}
            aria-label={secret ? "Hide secret" : "Reveal secret"}
            onClick={toggle}
          >
            {secret ? <EyeOff /> : <Eye />}
          </Button>
        </InputGroupAddon>
      </InputGroup>
      <FieldDescription>
        Every call is signed with it, so your server can check it really comes from Antigone Pay.
      </FieldDescription>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            action="muted"
            size="sm"
            className="-ml-3 self-start"
            loading={rotate.isPending}
          >
            {!rotate.isPending && <RefreshCw />}
            Rotate secret
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Rotate the signing secret?</AlertDialogTitle>
            <AlertDialogDescription>
              A new secret replaces the current one. Calls are signed with the new one from now on,
              so update your server or it will reject them.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-col-reverse sm:flex-row">
            <AlertDialogCancel asChild>
              <Button variant="outline" action="muted">
                Keep the current one
              </Button>
            </AlertDialogCancel>
            <AlertDialogAction asChild>
              <Button
                action="negative"
                onClick={async () => {
                  await rotate.mutateAsync().catch(() => undefined);
                  setSecret(null);
                }}
              >
                Rotate secret
              </Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Field>
  );
}

/** The webhook endpoint and its signing secret, as one block with one Save. */
export function WebhookSettingsCard() {
  const { query, merchant, webhook: view } = useMerchantSettings();
  const form = useWebhookForm(view?.prefill ?? null);
  const save = useSaveMerchantWebhook();
  // Signing cannot work (locked) or would sign for the wrong identity.
  const blocked = view?.status === "locked" || view?.status === "identity-mismatch";

  if (query.isLoading) return <Skeleton className="h-72 w-full" />;
  if (query.isError) {
    return (
      <Alert action="negative">
        <AlertTitle>Could not load your settings</AlertTitle>
        <AlertDescription>
          <Button
            size="sm"
            variant="outline"
            action="negative"
            className="mt-2"
            onClick={() => void query.refetch()}
          >
            <RefreshCw />
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (!merchant) {
    return (
      <Alert action="muted" icon={<KeyRound />}>
        <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-2">
          Finish setting up your account to add a webhook.
          <Button asChild size="sm" variant="outline" action="muted">
            <Link href="/dashboard">
              Go to setup
              <ArrowRight />
            </Link>
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  const onSubmit = ({ webhookUrl }: WebhookFormValues) =>
    save.mutate({ webhookUrl: webhookUrl === "" ? null : webhookUrl });
  const submit = form.handleSubmit(onSubmit);

  return (
    <>
      <SettingsIntegrityBanner
        view={view}
        labels={WEBHOOK_FIELD_LABELS}
        action={{ label: "Save to confirm", onClick: () => void submit(), loading: save.isPending }}
      />
      <Card>
        <CardHeader>
          <CardTitle>Endpoint</CardTitle>
          <CardDescription>
            We call this URL whenever a payment changes. Leave it empty to turn webhooks off.{" "}
            <Link href="/docs/webhooks" className="underline underline-offset-4">
              How webhooks work
            </Link>
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <form id="webhook-settings" noValidate onSubmit={submit}>
            <Controller
              control={form.control}
              name="webhookUrl"
              render={({ field, fieldState }) => (
                <Field invalid={fieldState.invalid}>
                  <FieldLabel>URL</FieldLabel>
                  <Input
                    {...field}
                    mono
                    placeholder="https://shop.example/hooks/antigone"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                </Field>
              )}
            />
          </form>
          <Separator />
          {merchant.hasWebhookSecret ? (
            <SecretRow />
          ) : (
            <p className="text-sm text-muted-foreground">
              Saving creates a signing secret. Your server uses it to check that each call really
              comes from Antigone Pay.
            </p>
          )}
        </CardContent>
        <CardFooter className="items-center justify-end gap-4">
          {blocked && (
            <p className="mr-auto text-xs text-muted-foreground">
              {view?.status === "locked"
                ? "Unlock your key to save changes."
                : "This browser is signed in to another account."}
            </p>
          )}
          <Button type="submit" form="webhook-settings" loading={save.isPending} disabled={blocked}>
            Save
          </Button>
        </CardFooter>
      </Card>
    </>
  );
}
