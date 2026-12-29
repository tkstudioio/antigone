"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  FieldError,
  Input,
  Skeleton,
} from "@tkstudio/design-system";
import { ArrowRight, CircleCheck, RefreshCw } from "lucide-react";
import { Controller } from "react-hook-form";

import { SettingRow } from "@/components/common/setting-row";
import { CurrencyField } from "@/components/currency-field";
import {
  LinkLifetimeSelect,
  linkTtlFromValue,
  linkTtlValue,
} from "@/components/link-lifetime-select";
import { PayoutAddressField, type PayoutMode } from "@/components/payout-address-field";
import { SettingsIntegrityBanner } from "@/components/settings-integrity-banner";
import {
  useCheckoutSettingsForm,
  useMerchantProfileForm,
  useMerchantSettings,
  useOwnArkadeAddress,
  useSaveSettingsPage,
  type CheckoutFormValues,
  type ProfileFormValues,
} from "@/hooks/merchant";
import { FIAT_PRICING_ENABLED } from "@/lib/fiat-pricing";
import { SETTINGS_FIELD_LABELS } from "@/lib/merchant/settings";
import { currencyBody } from "@/lib/merchant/setup";
import useProfileStore from "@/stores/profile";

/**
 * The whole settings page behind one Save: the business (name, where payments go) and the defaults
 * of new payments (currency, link lifetime, where the pay page links back to). Each card is one signed body;
 * only what changed is signed, one after the other, with one result.
 */
export function MerchantSettingsForm() {
  const { query, merchant, settings: view } = useMerchantSettings();
  const form = useMerchantProfileForm(view?.prefill ?? null);
  const storedDefaults: CheckoutFormValues = {
    currency: merchant?.defaultCurrency ?? "sats",
    linkTtl: linkTtlValue(merchant?.defaultLinkTtlMinutes ?? null),
    successUrl: merchant?.defaultSuccessUrl ?? "",
    cancelUrl: merchant?.defaultCancelUrl ?? "",
  };
  const defaultsForm = useCheckoutSettingsForm(storedDefaults);
  const save = useSaveSettingsPage();
  const ownAddress = useOwnArkadeAddress();
  // Signing cannot work (locked) or would sign for the wrong identity.
  const username = useProfileStore((s) => s.account?.username);
  const blocked = view?.status === "locked" || view?.status === "identity-mismatch";

  const [modeChoice, setModeChoice] = useState<PayoutMode | null>(null);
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

  const defaults = defaultsForm.watch();
  const defaultsChanged =
    defaults.currency !== storedDefaults.currency ||
    defaults.linkTtl !== storedDefaults.linkTtl ||
    defaults.successUrl.trim() !== storedDefaults.successUrl ||
    defaults.cancelUrl.trim() !== storedDefaults.cancelUrl;
  const settingsChanged =
    view?.status !== "ok" ||
    !prefill ||
    displayName.trim() !== prefill.displayName ||
    payoutAddress.trim() !== prefill.payoutAddress;
  const changed = settingsChanged || defaultsChanged;
  const firstRun = !merchant;

  const onSubmit = (values: ProfileFormValues, next: CheckoutFormValues) =>
    save.mutate(
      {
        settings: settingsChanged ? values : null,
        // The defaults need the merchant row: on first run they are saved only once changed.
        checkout: defaultsChanged
          ? {
              defaultLinkTtlMinutes: linkTtlFromValue(next.linkTtl),
              defaultSuccessUrl: next.successUrl || null,
              defaultCancelUrl: next.cancelUrl || null,
              ...currencyBody(FIAT_PRICING_ENABLED, next.currency),
            }
          : null,
      },
      { onSuccess: () => setFirstSave(firstRun) }
    );

  // Both cards must be valid before anything is signed; each shows its own errors.
  const submit = (event?: React.FormEvent) => {
    event?.preventDefault();
    void form.handleSubmit(
      (values) => defaultsForm.handleSubmit((next) => onSubmit(values, next))(),
      () => void defaultsForm.trigger()
    )();
  };

  function chooseMode(next: PayoutMode) {
    setModeChoice(next);
    if (next === "wallet" && own) form.setValue("payoutAddress", own, { shouldValidate: true });
  }

  return (
    <>
      <SettingsIntegrityBanner
        view={view}
        labels={SETTINGS_FIELD_LABELS}
        action={{ label: "Save to confirm", onClick: () => submit(), loading: save.isPending }}
      />
      <form noValidate onSubmit={submit} className="flex flex-col gap-6">
        <Card size="sm" className="gap-0 py-0">
          <CardHeader className="py-5">
            <CardTitle>Business</CardTitle>
            <CardDescription>
              Who you are to customers and where your money arrives.
            </CardDescription>
          </CardHeader>
          <Controller
            control={form.control}
            name="displayName"
            render={({ field, fieldState }) => (
              <SettingRow
                title="Business name"
                description="What customers see when they pay you."
                invalid={fieldState.invalid}
                control={<Input {...field} placeholder="Acme Coffee" autoComplete="off" />}
                error={fieldState.invalid && <FieldError errors={[fieldState.error]} />}
              />
            )}
          />
          <SettingRow
            group
            title="Where payments go"
            description="Applies to new payments. Ones already started keep their address."
            control={
              <PayoutAddressField
                form={form}
                mode={mode}
                onModeChange={chooseMode}
                ownAddress={ownAddress}
                hideLabel
              />
            }
          />
        </Card>

        <Card size="sm" className="gap-0 py-0">
          <CardHeader className="py-5">
            <CardTitle>New payments</CardTitle>
            <CardDescription>
              Every payment you create here uses these. The API can set its own.
            </CardDescription>
          </CardHeader>
          {FIAT_PRICING_ENABLED && (
            <Controller
              control={defaultsForm.control}
              name="currency"
              render={({ field }) => (
                <SettingRow
                  group
                  title="Currency"
                  description="Prices of new payments. Payments you already made keep theirs."
                  control={
                    <CurrencyField
                      value={field.value}
                      onChange={field.onChange}
                      disabled={blocked}
                    />
                  }
                />
              )}
            />
          )}
          <Controller
            control={defaultsForm.control}
            name="linkTtl"
            render={({ field }) => (
              <SettingRow
                title="Payment link lifetime"
                description="How long a new link can be opened."
                disabled={blocked}
                control={
                  <LinkLifetimeSelect
                    value={field.value}
                    onChange={field.onChange}
                    stored={merchant?.defaultLinkTtlMinutes ?? null}
                    standardMinutes={query.data?.gatewayDefaultLinkTtlMinutes ?? 30}
                    disabled={blocked}
                  />
                }
              />
            )}
          />
          <Controller
            control={defaultsForm.control}
            name="successUrl"
            render={({ field, fieldState }) => (
              <SettingRow
                title="After a payment"
                description="Where the “Return to your shop” button on the receipt leads. Empty: no button."
                invalid={fieldState.invalid}
                control={
                  <Input
                    {...field}
                    inputMode="url"
                    placeholder="https://shop.example/thanks"
                    autoComplete="off"
                    spellCheck={false}
                  />
                }
                error={fieldState.invalid && <FieldError errors={[fieldState.error]} />}
              />
            )}
          />
          <Controller
            control={defaultsForm.control}
            name="cancelUrl"
            render={({ field, fieldState }) => (
              <SettingRow
                title="Cancelled payment"
                description="Where the “Back to your shop” link leads a customer who does not pay. Empty: no link."
                invalid={fieldState.invalid}
                control={
                  <Input
                    {...field}
                    inputMode="url"
                    placeholder="https://shop.example/cart"
                    autoComplete="off"
                    spellCheck={false}
                  />
                }
                error={fieldState.invalid && <FieldError errors={[fieldState.error]} />}
              />
            )}
          />
        </Card>

        <div className="flex items-center justify-end gap-4">
          <p className="text-xs text-muted-foreground">
            {blocked
              ? view?.status === "locked"
                ? "Unlock your key to save changes."
                : "This browser is signed in to another account."
              : "Changes are signed with your key."}
          </p>
          <Button type="submit" loading={save.isPending} disabled={blocked || !changed}>
            Save changes
          </Button>
        </div>
      </form>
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
