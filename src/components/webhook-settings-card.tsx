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
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  FieldError,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Skeleton,
} from "@tkstudio/design-system";
import { ArrowRight, Eye, EyeOff, KeyRound, RefreshCw } from "lucide-react";
import { Controller } from "react-hook-form";

import { CopyButton } from "@/components/common/copy-button";
import { SettingRow } from "@/components/common/setting-row";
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

/** The signing secret: hidden until revealed, rotatable. Both are signed with the merchant key. */
function SecretRow({ blocked }: { blocked: boolean }) {
  const [secret, setSecret] = useState<string | null>(null);
  const reveal = useRevealWebhookSecret();
  const rotate = useRotateWebhookSecret();

  async function toggle() {
    if (secret) return setSecret(null);
    setSecret((await reveal.mutateAsync().catch(() => null)) ?? null);
  }

  return (
    <SettingRow
      title="Signing secret"
      description="Every call is signed with it, so your server can check it really comes from Antigone Pay."
      control={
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
              disabled={blocked && !secret}
              aria-label={secret ? "Hide secret" : "Reveal secret"}
              onClick={toggle}
            >
              {secret ? <EyeOff /> : <Eye />}
            </Button>
          </InputGroupAddon>
        </InputGroup>
      }
      action={
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button
              type="button"
              variant="outline"
              action="muted"
              loading={rotate.isPending}
              disabled={blocked}
            >
              Rotate
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Rotate the signing secret?</AlertDialogTitle>
              <AlertDialogDescription>
                A new secret replaces the current one. Calls are signed with the new one from now
                on, so update your server or it will reject them.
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
      }
    />
  );
}

/** The webhook endpoint and its signing secret: one card, one row each. */
export function WebhookSettingsCard() {
  const { query, merchant, webhook: view } = useMerchantSettings();
  const form = useWebhookForm(view?.prefill ?? null);
  const save = useSaveMerchantWebhook();
  // Signing cannot work (locked) or would sign for the wrong identity.
  const blocked = view?.status === "locked" || view?.status === "identity-mismatch";

  if (query.isLoading) return <Skeleton className="h-64 w-full" />;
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

  const savedUrl = view?.prefill?.webhookUrl ?? "";
  // A stored value that is not the signed one can always be saved again, to confirm it.
  const changed =
    view?.status === "mismatch" ||
    view?.status === "unverified" ||
    form.watch("webhookUrl").trim() !== savedUrl;
  const on = merchant.webhookUrl !== null;

  return (
    <>
      <SettingsIntegrityBanner
        view={view}
        labels={WEBHOOK_FIELD_LABELS}
        action={{ label: "Save to confirm", onClick: () => void submit(), loading: save.isPending }}
      />
      <Card size="sm" className="gap-0 py-0">
        <CardHeader className="flex-row items-center justify-between gap-4 py-5">
          <div className="flex flex-col gap-1.5">
            <CardTitle>Endpoint</CardTitle>
            <CardDescription>
              Where your server listens.{" "}
              <Link href="/docs/webhooks" className="underline underline-offset-4">
                How webhooks work
              </Link>
            </CardDescription>
          </div>
          <Badge variant="soft" action={on ? "positive" : "muted"}>
            {on ? "On" : "Off"}
          </Badge>
        </CardHeader>
        <form noValidate onSubmit={submit}>
          <Controller
            control={form.control}
            name="webhookUrl"
            render={({ field, fieldState }) => (
              <SettingRow
                title="URL"
                description="Called whenever a payment changes. Leave it empty to turn webhooks off."
                invalid={fieldState.invalid}
                control={
                  <Input
                    {...field}
                    mono
                    placeholder="https://shop.example/hooks/antigone"
                    autoComplete="off"
                    spellCheck={false}
                  />
                }
                action={
                  <Button type="submit" loading={save.isPending} disabled={blocked || !changed}>
                    Save
                  </Button>
                }
                error={
                  fieldState.invalid ? (
                    <FieldError errors={[fieldState.error]} />
                  ) : blocked ? (
                    <p className="text-xs text-muted-foreground">
                      {view?.status === "locked"
                        ? "Unlock your key to save changes."
                        : "This browser is signed in to another account."}
                    </p>
                  ) : null
                }
              />
            )}
          />
        </form>
        {merchant.hasWebhookSecret ? (
          <SecretRow blocked={blocked} />
        ) : (
          <p className="border-t border-border px-5 py-5 text-sm text-muted-foreground">
            Saving a URL creates a signing secret. Your server uses it to check that each call
            really comes from Antigone Pay.
          </p>
        )}
      </Card>
    </>
  );
}
