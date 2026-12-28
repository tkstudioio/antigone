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
import { PayoutAddressField, type PayoutMode } from "@/components/payout-address-field";
import { useMerchantKey } from "@/hooks/accounts";
import { useGatewayConfig } from "@/hooks/checkout";
import {
  useMerchantProfileForm,
  useOwnArkadeAddress,
  useSaveMerchantSettings,
  type ProfileFormValues,
} from "@/hooks/merchant";
import useProfileStore from "@/stores/profile";

type Step = "business" | "payout" | "ready";

const STEPS: Step[] = ["business", "payout", "ready"];
const STEP_LABELS = ["Your business", "Your money", "Ready"] as const;

/**
 * Account setup, shown instead of the payments until it is done: the two things a payment needs
 * (business name, where the money goes), one question per step, then how a payment works. Both
 * answers are saved together at the end of the second step, with the same signed request as the
 * Settings page. `onSaving` lets the parent keep the wizard up for the last step, when the
 * settings already exist.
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
  const [step, setStep] = useState<Step>("business");
  const [mode, setMode] = useState<PayoutMode>("wallet");
  const form = useMerchantProfileForm(null);
  const username = useProfileStore((s) => s.account?.username);
  const locked = useMerchantKey() === null;
  const ownAddress = useOwnArkadeAddress();
  const save = useSaveMerchantSettings();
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
    save.mutate(values, { onSuccess: () => setStep("ready") });
  }

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-8 py-4 sm:py-10">
      <Stepper
        labels={STEP_LABELS}
        current={STEPS.indexOf(step) + 1}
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
              void form.handleSubmit(finish)(e);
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
            {locked && (
              <Alert action="warning" icon={<LockKeyhole />}>
                <AlertDescription>Unlock your account to continue.</AlertDescription>
              </Alert>
            )}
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
