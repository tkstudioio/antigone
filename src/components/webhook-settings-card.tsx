"use client";

import { useState } from "react";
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
  Skeleton,
} from "@tkstudio/design-system";
import { Eye, EyeOff, RefreshCw } from "lucide-react";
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

function WebhookSecretCard() {
  const [secret, setSecret] = useState<string | null>(null);
  const reveal = useRevealWebhookSecret();
  const rotate = useRotateWebhookSecret();

  async function toggle() {
    if (secret) return setSecret(null);
    setSecret((await reveal.mutateAsync()) ?? null);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Signing secret</CardTitle>
        <CardDescription>
          Every webhook is signed with it. Use it on your server to check that a delivery really
          comes from the gateway.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Field>
          <FieldLabel>Secret</FieldLabel>
          <InputGroup>
            <InputGroupInput
              readOnly
              mono
              type={secret ? "text" : "password"}
              value={secret ?? "whsec_••••••••••••••••"}
            />
            <InputGroupAddon>
              {secret && (
                <CopyButton value={secret} label="Copy secret" successText="Secret copied" />
              )}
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
            Hidden until you reveal it; it stays on this page only.
          </FieldDescription>
        </Field>
      </CardContent>
      <CardFooter>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button
              type="button"
              variant="outline"
              action="negative"
              size="sm"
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
                A new secret replaces the current one. Deliveries are signed with the new one from
                now on, so update your server or it will reject them.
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
                  Sign and rotate
                </Button>
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardFooter>
    </Card>
  );
}

/** Webhook URL editing plus the signing secret (reveal and rotate). */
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
        <AlertDescription>Check your connection and reload the page.</AlertDescription>
      </Alert>
    );
  }

  if (!merchant) {
    return (
      <Alert action="warning">
        <AlertTitle>Set a payout address first</AlertTitle>
        <AlertDescription>
          Add your payout address in Settings, then come back here to set the webhook.
        </AlertDescription>
      </Alert>
    );
  }

  const onSubmit = ({ webhookUrl }: WebhookFormValues) =>
    save.mutate({ webhookUrl: webhookUrl === "" ? null : webhookUrl });

  return (
    <>
      <SettingsIntegrityBanner view={view} labels={WEBHOOK_FIELD_LABELS} />
      <Card>
        <CardHeader>
          <CardTitle>Endpoint</CardTitle>
          <CardDescription>
            We call this URL when a payment changes state. Leave it empty to turn webhooks off.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form id="webhook-settings" noValidate onSubmit={form.handleSubmit(onSubmit)}>
            <Controller
              control={form.control}
              name="webhookUrl"
              render={({ field, fieldState }) => (
                <Field invalid={fieldState.invalid}>
                  <FieldLabel>Endpoint URL</FieldLabel>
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
        </CardContent>
        <CardFooter className="justify-end gap-4">
          {blocked && (
            <p className="mr-auto text-xs text-muted-foreground">
              {view?.status === "locked"
                ? "Unlock your key to sign changes."
                : "Signing is off: this session is for another account."}
            </p>
          )}
          <Button type="submit" form="webhook-settings" loading={save.isPending} disabled={blocked}>
            Sign and save
          </Button>
        </CardFooter>
      </Card>
      {merchant.hasWebhookSecret && <WebhookSecretCard />}
    </>
  );
}
