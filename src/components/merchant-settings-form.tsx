"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardFooter,
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  Input,
  RadioGroup,
  RadioGroupItem,
  Separator,
  Skeleton,
} from "@tkstudio/design-system";
import { ArrowRight, CircleCheck, RefreshCw } from "lucide-react";
import { Controller } from "react-hook-form";

import {
  LinkLifetimeField,
  linkTtlFromValue,
  linkTtlValue,
} from "@/components/payment-link-settings-card";
import { SettingsIntegrityBanner } from "@/components/settings-integrity-banner";
import {
  useMerchantProfileForm,
  useMerchantSettings,
  useOwnArkadeAddress,
  useSaveSettingsPage,
  type ProfileFormValues,
} from "@/hooks/merchant";
import { SETTINGS_FIELD_LABELS } from "@/lib/merchant/settings";
import { cn } from "@/lib/utils";
import useProfileStore from "@/stores/profile";

type PayoutMode = "wallet" | "other";

const shortAddress = (a: string) => (a.length > 24 ? `${a.slice(0, 12)}…${a.slice(-8)}` : a);

/** One choice of the "where payments go" group: a bordered row that lights up when selected. */
function Choice({
  value,
  title,
  badge,
  hint,
  children,
}: {
  value: PayoutMode;
  title: string;
  badge?: string;
  hint?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-3 rounded-lg border border-border p-4 transition-colors",
        "hover:bg-muted/50 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5"
      )}
    >
      <RadioGroupItem value={value} className="mt-0.5" />
      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="flex items-center gap-2">
          <span className="font-sans-medium text-foreground">{title}</span>
          {badge && (
            <Badge variant="soft" action="positive">
              {badge}
            </Badge>
          )}
        </span>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
        {children}
      </span>
    </label>
  );
}

/**
 * The whole settings page: business name, where payments go and the default link lifetime, behind
 * one Save. The name and address are one signed body and the lifetime another; only what changed
 * is signed, one after the other, with one result.
 */
export function MerchantSettingsForm() {
  const { query, merchant, settings: view } = useMerchantSettings();
  const form = useMerchantProfileForm(view?.prefill ?? null);
  const save = useSaveSettingsPage();
  const ownAddress = useOwnArkadeAddress();
  // Signing cannot work (locked) or would sign for the wrong identity.
  const username = useProfileStore((s) => s.account?.username);
  const blocked = view?.status === "locked" || view?.status === "identity-mismatch";

  const [modeChoice, setModeChoice] = useState<PayoutMode | null>(null);
  const [ttlChoice, setTtlChoice] = useState<string | null>(null);
  const [firstSave, setFirstSave] = useState(false);

  const own = ownAddress.data;
  const prefill = view?.prefill ?? null;
  // Saved to another address than this wallet's: show it as the "other" choice.
  const mode: PayoutMode =
    modeChoice ?? (prefill && own && prefill.payoutAddress !== own ? "other" : "wallet");
  const payoutAddress = form.watch("payoutAddress");
  const displayName = form.watch("displayName");

  // First setup: the name is the account's username and the payout is this wallet, so saving is
  // one click. Never over a value the merchant already typed.
  useEffect(() => {
    if (!query.isSuccess || merchant) return;
    if (username && form.getValues("displayName") === "") form.setValue("displayName", username);
  }, [query.isSuccess, merchant, username, form]);

  // "Into your wallet" always means this key's wallet address.
  useEffect(() => {
    if (mode === "wallet" && own && payoutAddress !== own) form.setValue("payoutAddress", own);
  }, [mode, own, payoutAddress, form]);

  if (query.isLoading) return <Skeleton className="h-96 w-full" />;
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

  const storedTtl = merchant?.defaultLinkTtlMinutes ?? null;
  const ttlValue = ttlChoice ?? linkTtlValue(storedTtl);
  const ttlChanged = ttlChoice !== null && ttlChoice !== linkTtlValue(storedTtl);
  const settingsChanged =
    view?.status !== "ok" ||
    !prefill ||
    displayName.trim() !== prefill.displayName ||
    payoutAddress.trim() !== prefill.payoutAddress;
  const changed = settingsChanged || ttlChanged;
  const firstRun = !merchant;

  const onSubmit = (values: ProfileFormValues) =>
    save.mutate(
      {
        settings: settingsChanged ? values : null,
        // The lifetime needs the merchant row: on first run it is saved only once it was changed.
        checkout: ttlChanged ? { defaultLinkTtlMinutes: linkTtlFromValue(ttlValue) } : null,
      },
      {
        onSuccess: () => {
          setTtlChoice(null);
          setFirstSave(firstRun);
        },
      }
    );

  const submit = form.handleSubmit(onSubmit);

  function chooseMode(next: string) {
    setModeChoice(next as PayoutMode);
    if (next === "wallet" && own) form.setValue("payoutAddress", own, { shouldValidate: true });
  }

  return (
    <>
      <SettingsIntegrityBanner
        view={view}
        labels={SETTINGS_FIELD_LABELS}
        action={{ label: "Save to confirm", onClick: () => void submit(), loading: save.isPending }}
      />
      <Card>
        <CardContent>
          <form id="merchant-settings" noValidate onSubmit={submit}>
            <FieldGroup>
              <Controller
                control={form.control}
                name="displayName"
                render={({ field, fieldState }) => (
                  <Field invalid={fieldState.invalid}>
                    <FieldLabel>Business name</FieldLabel>
                    <Input {...field} placeholder="Acme Coffee" autoComplete="off" />
                    <FieldDescription>What customers see when they pay you.</FieldDescription>
                    {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                  </Field>
                )}
              />

              <Controller
                control={form.control}
                name="payoutAddress"
                render={({ field, fieldState }) => (
                  <Field invalid={fieldState.invalid}>
                    <FieldLabel>Where payments go</FieldLabel>
                    <RadioGroup value={mode} onValueChange={chooseMode}>
                      <Choice
                        value="wallet"
                        title="Into your Antigone wallet"
                        badge="Recommended"
                        hint={
                          own ? (
                            <span className="font-mono">{shortAddress(own)}</span>
                          ) : ownAddress.isError ? (
                            "We couldn't read your wallet address. Try again in a moment."
                          ) : (
                            "Money lands in the wallet you can spend from."
                          )
                        }
                      />
                      <Choice value="other" title="Another Arkade address">
                        {mode === "other" && (
                          <Input
                            {...field}
                            mono
                            placeholder="tark1…"
                            autoComplete="off"
                            spellCheck={false}
                            aria-label="Arkade address"
                            className="mt-1"
                          />
                        )}
                      </Choice>
                    </RadioGroup>
                    {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                  </Field>
                )}
              />

              <Separator />

              <LinkLifetimeField
                value={ttlValue}
                onChange={setTtlChoice}
                stored={storedTtl}
                standardMinutes={query.data?.gatewayDefaultLinkTtlMinutes ?? 1440}
                disabled={blocked}
              />
            </FieldGroup>
          </form>
        </CardContent>
        <CardFooter className="items-center justify-end gap-4">
          <p className="mr-auto text-xs text-muted-foreground">
            {blocked
              ? view?.status === "locked"
                ? "Unlock your key to save changes."
                : "This browser is signed in to another account."
              : "Changes are signed with your key."}
          </p>
          <Button
            type="submit"
            form="merchant-settings"
            loading={save.isPending}
            disabled={blocked || !changed}
          >
            Save
          </Button>
        </CardFooter>
      </Card>
      {save.isSuccess && !changed && (
        <Alert action="positive" icon={<CircleCheck />}>
          <AlertTitle>{firstSave ? "You're ready to take payments" : "Settings saved"}</AlertTitle>
          <AlertDescription>
            <Button asChild size="sm" className="mt-2">
              <Link href="/dashboard">
                {firstSave ? "Create your first payment" : "Back to payments"}
                <ArrowRight />
              </Link>
            </Button>
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}
