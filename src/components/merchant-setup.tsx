"use client";

import { useEffect, useId, useState } from "react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  Field,
  FieldError,
  FieldLabel,
  Input,
} from "@tkstudio/design-system";
import { LockKeyhole, Plus, QrCode, RefreshCw, ScanLine, Wallet, WifiOff } from "lucide-react";
import { Controller } from "react-hook-form";

import { StepFooter, StepFrame, Stepper } from "@/components/common/step-wizard";
import { CurrencyField } from "@/components/currency-field";
import { PayoutAddressField, type PayoutMode } from "@/components/payout-address-field";
import { useMerchantKey } from "@/hooks/accounts";
import { useGatewayConfig } from "@/hooks/checkout";
import {
  useMerchantProfileForm,
  useMerchantSettingsQuery,
  useOwnArkadeAddress,
  useSaveSettingsPage,
  type ProfileFormValues,
} from "@/hooks/merchant";
import { FIAT_PRICING_ENABLED } from "@/lib/fiat-pricing";
import {
  currencyBody,
  setupSteps,
  type CurrencyChoice,
  type SetupStep,
} from "@/lib/merchant/setup";
import useProfileStore from "@/stores/profile";

const STEPS = setupSteps(FIAT_PRICING_ENABLED);

/**
 * Account setup, shown instead of the payments until it is done: the two things a payment needs
 * (business name, where the money goes) and, with prices in a currency, the one its prices are in; one question per
 * step, then how a payment works. The answers are saved together after the last question, with the same signed
 * requests as the Settings page: the business first, then the currency. `onSaving` lets the parent keep the wizard up
 * once the settings exist: until the currency is saved too, and for the last step.
 */
export function MerchantSetup({
  onSaving,
  onCreatePayment,
  onClose,
}: {
  onSaving: () => void;
  onCreatePayment: () => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState<SetupStep>("business");
  const [currency, setCurrency] = useState<CurrencyChoice | null>(null);
  const [mode, setMode] = useState<PayoutMode>("wallet");
  const form = useMerchantProfileForm(null);
  const username = useProfileStore((s) => s.account?.username);
  const locked = useMerchantKey() === null;
  const ownAddress = useOwnArkadeAddress();
  const save = useSaveSettingsPage();
  // Null until the business is saved.
  const stored = useMerchantSettingsQuery().data?.merchant ?? null;
  const addressNoticeId = useId();
  const addressMissing = !locked && mode === "wallet" && !ownAddress.data;

  // Suggest the username, never over something already typed.
  useEffect(() => {
    if (username && form.getValues("displayName") === "") form.setValue("displayName", username);
  }, [username, form]);

  function chooseMode(next: PayoutMode) {
    setMode(next);
    form.setValue("payoutAddress", "");
    form.clearErrors("payoutAddress");
  }

  function finish(values: ProfileFormValues) {
    onSaving();
    // Saved by a try whose currency failed: only what is left is signed.
    const saved =
      stored?.displayName === values.displayName && stored.payoutAddress === values.payoutAddress;
    save.mutate(
      {
        settings: saved ? null : values,
        checkout: currency
          ? {
              defaultLinkTtlMinutes: stored?.defaultLinkTtlMinutes ?? null,
              defaultSuccessUrl: stored?.defaultSuccessUrl ?? null,
              defaultCancelUrl: stored?.defaultCancelUrl ?? null,
              ...currencyBody(FIAT_PRICING_ENABLED, currency),
            }
          : null,
      },
      { onSuccess: () => setStep("ready") }
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-8 py-4 sm:py-10">
      <Stepper
        labels={STEPS.labels}
        current={STEPS.ids.indexOf(step) + 1}
        ariaLabel="Account setup progress"
      />

      {step === "business" && (
        <StepFrame
          key="business"
          title="What is your business called?"
          description="Customers see this name when they pay you. You can change it later."
        >
          <form
            noValidate
            className="flex flex-col gap-8"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await form.trigger("displayName")) setStep("payout");
            }}
          >
            <Controller
              control={form.control}
              name="displayName"
              render={({ field, fieldState }) => (
                <Field invalid={fieldState.invalid}>
                  <FieldLabel>Business name</FieldLabel>
                  <Input {...field} placeholder="Acme Coffee" autoComplete="off" autoFocus />
                  {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                </Field>
              )}
            />
            <StepFooter>
              <Button type="submit" size="lg">
                Continue
              </Button>
            </StepFooter>
          </form>
        </StepFrame>
      )}

      {step === "payout" && (
        <StepFrame
          key="payout"
          title="Where should your money arrive?"
          description="Not sure? Keep the first choice. You can change it later in Settings."
        >
          <form
            noValidate
            className="flex flex-col gap-8"
            onSubmit={(e) => {
              if (mode === "wallet" && ownAddress.data) {
                form.setValue("payoutAddress", ownAddress.data);
              }
              void form.handleSubmit(FIAT_PRICING_ENABLED ? () => setStep("currency") : finish)(e);
            }}
          >
            <PayoutAddressField
              form={form}
              mode={mode}
              onModeChange={chooseMode}
              ownAddress={ownAddress}
              hideLabel
              hideAddressError
            />
            {locked && <LockedNotice />}
            {addressMissing && <WalletAddressNotice id={addressNoticeId} ownAddress={ownAddress} />}
            <StepFooter>
              <Button
                type="button"
                variant="ghost"
                action="muted"
                size="lg"
                disabled={save.isPending}
                onClick={() => setStep("business")}
              >
                Back
              </Button>
              <Button
                type="submit"
                size="lg"
                loading={save.isPending}
                disabled={locked || addressMissing}
                aria-describedby={addressMissing ? addressNoticeId : undefined}
              >
                {FIAT_PRICING_ENABLED ? "Continue" : "Finish setup"}
              </Button>
            </StepFooter>
          </form>
        </StepFrame>
      )}

      {step === "currency" && (
        <StepFrame
          key="currency"
          title="Which currency do you price in?"
          description="Customers pay in Bitcoin. You can change it later in Settings."
        >
          <form
            noValidate
            className="flex flex-col gap-8"
            onSubmit={(e) => void form.handleSubmit(finish)(e)}
          >
            <CurrencyField value={currency} onChange={setCurrency} disabled={save.isPending} />
            {locked && <LockedNotice />}
            {save.isError && stored && (
              <Alert action="warning" icon={<WifiOff />}>
                <AlertDescription>
                  Your business is saved, but your currency is not. Try Finish setup again.
                </AlertDescription>
              </Alert>
            )}
            <StepFooter>
              <Button
                type="button"
                variant="ghost"
                action="muted"
                size="lg"
                disabled={save.isPending}
                onClick={() => setStep("payout")}
              >
                Back
              </Button>
              <Button
                type="submit"
                size="lg"
                loading={save.isPending}
                disabled={locked || currency === null}
              >
                Finish setup
              </Button>
            </StepFooter>
          </form>
        </StepFrame>
      )}

      {step === "ready" && (
        <ReadyStep mode={mode} onCreatePayment={onCreatePayment} onClose={onClose} />
      )}
    </div>
  );
}

function LockedNotice() {
  return (
    <Alert action="warning" icon={<LockKeyhole />}>
      <AlertDescription>Unlock your account to continue.</AlertDescription>
    </Alert>
  );
}

/**
 * Why the setup cannot be finished yet: this wallet's address comes from the operator's info, which
 * is still loading or could not be read. Stays up, with its button busy, while it is read again.
 */
function WalletAddressNotice({
  id,
  ownAddress,
}: {
  id: string;
  ownAddress: ReturnType<typeof useOwnArkadeAddress>;
}) {
  // Offline the query waits, paused, instead of failing.
  const failed = ownAddress.errorUpdateCount > 0 || ownAddress.fetchStatus === "paused";
  if (!failed) {
    return (
      <Alert id={id} icon={<Wallet />}>
        <AlertDescription>
          Getting your wallet address. You can finish as soon as it is here, or choose another
          Arkade address above.
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <Alert id={id} action="warning" icon={<WifiOff />}>
      <AlertTitle>We couldn&apos;t get your wallet address</AlertTitle>
      <AlertDescription>
        <p>
          You need it to finish the setup. Check your connection and try again, or choose another
          Arkade address above.
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          action="warning"
          className="mt-2"
          loading={ownAddress.isFetching}
          onClick={() => void ownAddress.refetch()}
        >
          <RefreshCw />
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function ReadyStep({
  mode,
  onCreatePayment,
  onClose,
}: {
  mode: PayoutMode;
  onCreatePayment: () => void;
  onClose: () => void;
}) {
  const timing = useGatewayConfig().data?.config.timing;
  const days = timing ? Math.round(timing.disputeWindowSec / 86_400) : 0;
  const hold = days > 1 ? `${days} days` : "a short time";
  const destination = mode === "wallet" ? "your wallet" : "your address";

  const how = [
    {
      icon: <QrCode />,
      title: "You enter the amount",
      text: "You get a QR code and a link for that payment.",
    },
    {
      icon: <ScanLine />,
      title: "Your customer scans and pays",
      text: "You see it here as soon as it is paid.",
    },
    {
      icon: <Wallet />,
      title: `The money reaches ${destination}`,
      text: `It is held safely for ${hold} in case of a problem, or arrives sooner if the customer confirms the order.`,
    },
  ];

  return (
    <StepFrame
      key="ready"
      title="You're ready to get paid"
      description="Here is how each payment works."
    >
      <Card>
        <CardContent>
          <ol className="flex flex-col gap-6">
            {how.map((item) => (
              <li key={item.title} className="flex items-start gap-4">
                <span
                  aria-hidden
                  className="flex size-10 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary-text [&_svg]:size-5"
                >
                  {item.icon}
                </span>
                <div className="flex flex-col gap-1">
                  <p className="font-sans-semibold text-heading">{item.title}</p>
                  <p className="text-sm text-pretty text-muted-foreground">{item.text}</p>
                </div>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>
      <StepFooter>
        <Button variant="ghost" action="muted" size="lg" onClick={onClose}>
          Go to payments
        </Button>
        <Button size="lg" autoFocus onClick={onCreatePayment}>
          <Plus /> Create your first payment
        </Button>
      </StepFooter>
    </StepFrame>
  );
}
