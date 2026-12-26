"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Controller } from "react-hook-form";
import { Eye, EyeOff, TriangleAlert } from "lucide-react";

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Muted,
} from "@tkstudio/design-system";

import {
  useCreateAccountMutation,
  useCreatePassphraseForm,
  useCreateUsernameForm,
} from "@/hooks/accounts";
import { MIN_PASSPHRASE_LENGTH } from "@/lib/auth/passphrase";
import { generateMnemonic } from "@/lib/utils";

import { AccountCreatedScene } from "@/components/account-created-scene";
import { StepFooter, StepFrame, Stepper } from "@/components/common/step-wizard";
import { KeyCoin } from "@/components/key-coin";
import { SeedPhraseVerify } from "@/components/seed-phrase-verify";
import useCreateStage, { type CreateStage } from "@/stores/create-stage";

type Step = "username" | "backup" | "verify" | "passphrase";

const STEP_LABELS = ["Username", "Seed phrase", "Check", "Passphrase"] as const;

const STEP_NUMBER: Record<Step, CreateStage> = { username: 1, backup: 2, verify: 3, passphrase: 4 };

/** Number of seed words the user re-types to prove the backup. */
const VERIFY_WORD_COUNT = 3;

/**
 * Account creation wizard: username → seed phrase backup → backup check → passphrase → signed in.
 * The mnemonic is generated here and only lives in memory; the account is registered, stored
 * (encrypted vault) and signed in at the last step, since the key depends on the passphrase.
 * The coin (`KeyCoin`, in the brand panel on desktop, next to the stepper on mobile) follows the step.
 */
export function CreateAccountWizard() {
  const [step, setStep] = useState<Step>("username");
  const [username, setUsername] = useState("");
  const [mnemonic, setMnemonic] = useState("");
  const [positions, setPositions] = useState<number[]>([]);

  const [created, setCreated] = useState(false);

  const words = mnemonic.split(" ");
  const current = STEP_NUMBER[step];
  const stage: CreateStage = created ? 5 : current;

  const setStage = useCreateStage((s) => s.setStage);
  useEffect(() => setStage(stage), [setStage, stage]);
  useEffect(() => () => setStage(1), [setStage]);

  return (
    <div className="flex w-full flex-col gap-8">
      <div className="flex items-center gap-4">
        <KeyCoin stage={stage} className="w-14 shrink-0 lg:hidden" />
        <Stepper labels={STEP_LABELS} current={current} ariaLabel="Account creation progress" />
      </div>
      {step === "username" && (
        <UsernameStep
          initial={username}
          onSubmit={(value) => {
            setUsername(value);
            // Going back and forward keeps the words already shown: they are only drawn once.
            if (!mnemonic) setMnemonic(generateMnemonic());
            setStep("backup");
          }}
        />
      )}
      {step === "backup" && (
        <BackupStep
          words={words}
          onBack={() => setStep("username")}
          onContinue={() => {
            // Fresh random positions on every attempt, so a retry is not a lookup of the last one.
            setPositions(pickPositions(words.length, VERIFY_WORD_COUNT));
            setStep("verify");
          }}
        />
      )}
      {step === "verify" && (
        <StepFrame title="Check your copy" description="Type the highlighted words.">
          <SeedPhraseVerify
            words={words}
            positions={positions}
            onVerified={() => setStep("passphrase")}
            onShowWords={() => setStep("backup")}
            onSkip={() => setStep("passphrase")}
          />
        </StepFrame>
      )}
      {step === "passphrase" && (
        <PassphraseStep
          username={username}
          mnemonic={mnemonic}
          onBack={() => setStep("verify")}
          onCreated={() => setCreated(true)}
        />
      )}
      {created && <AccountCreatedScene username={username} />}
    </div>
  );
}

function UsernameStep({
  initial,
  onSubmit,
}: {
  initial: string;
  onSubmit: (username: string) => void;
}) {
  const form = useCreateUsernameForm(initial);

  return (
    <StepFrame title="Choose a username" description="It is shown in your merchant dashboard.">
      <form
        className="flex w-full flex-col gap-8"
        onSubmit={form.handleSubmit((values) => onSubmit(values.username))}
      >
        <FieldGroup className="gap-6">
          <Controller
            control={form.control}
            name="username"
            render={({ field, fieldState }) => (
              <Field invalid={fieldState.invalid}>
                <FieldLabel>Username</FieldLabel>
                <Input {...field} placeholder="Username" autoComplete="off" autoFocus />
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
        </FieldGroup>

        <StepFooter>
          <Button type="submit" size="lg">
            Continue
          </Button>
        </StepFooter>
      </form>

      <Muted className="text-center">
        Already have an account?{" "}
        <Link href="/login" className="text-foreground underline underline-offset-4">
          Sign in
        </Link>
      </Muted>
    </StepFrame>
  );
}

function BackupStep({
  words,
  onBack,
  onContinue,
}: {
  words: string[];
  onBack: () => void;
  onContinue: () => void;
}) {
  return (
    <StepFrame
      title="Write down your seed phrase"
      description="These 12 words, in order, on paper."
    >
      <ol className="grid grid-cols-2 gap-2 rounded-lg bg-muted p-3 sm:grid-cols-3">
        {words.map((word, i) => (
          <li
            key={i}
            // Struck one after the other, in step with the coin's beads.
            style={{ animationDelay: `${150 + i * 60}ms` }}
            className="flex items-baseline gap-2 rounded-md bg-card px-3 py-2 font-mono text-sm duration-500 fill-mode-both motion-safe:animate-in motion-safe:blur-in-sm motion-safe:fade-in-0 motion-safe:zoom-in-95"
          >
            <span className="w-5 text-right text-xs text-muted-foreground tabular-nums select-none">
              {i + 1}
            </span>
            <span className="font-medium">{word}</span>
          </li>
        ))}
      </ol>

      <Alert action="warning" icon={<TriangleAlert />}>
        <AlertDescription>
          Keep them offline. They are shown only once and there is no recovery.
        </AlertDescription>
      </Alert>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          onContinue();
        }}
      >
        <StepFooter>
          <Button type="button" variant="ghost" action="muted" size="lg" onClick={onBack}>
            Back
          </Button>
          {/* Focused so that Enter confirms. */}
          <Button type="submit" size="lg" autoFocus>
            I wrote them down
          </Button>
        </StepFooter>
      </form>
    </StepFrame>
  );
}

function PassphraseStep({
  username,
  mnemonic,
  onBack,
  onCreated,
}: {
  username: string;
  mnemonic: string;
  onBack: () => void;
  onCreated: () => void;
}) {
  const form = useCreatePassphraseForm();
  const mutation = useCreateAccountMutation();
  const [shown, setShown] = useState(false);

  const toggle = (
    <InputGroupAddon>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        action="muted"
        aria-label={shown ? "Hide passphrase" : "Show passphrase"}
        aria-pressed={shown}
        onClick={() => setShown((v) => !v)}
      >
        {shown ? <EyeOff /> : <Eye />}
      </Button>
    </InputGroupAddon>
  );

  return (
    <StepFrame
      title="Set a passphrase"
      description="You will enter it every time you sign in. It cannot be reset."
    >
      <form
        className="flex w-full flex-col gap-8"
        onSubmit={form.handleSubmit(({ passphrase }) =>
          mutation.mutate({ username, mnemonic, passphrase }, { onSuccess: onCreated })
        )}
      >
        <FieldGroup className="gap-6">
          <Controller
            control={form.control}
            name="passphrase"
            render={({ field, fieldState }) => (
              <Field invalid={fieldState.invalid}>
                <FieldLabel>Passphrase</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    {...field}
                    type={shown ? "text" : "password"}
                    placeholder="Your passphrase"
                    autoComplete="new-password"
                    autoFocus
                  />
                  {toggle}
                </InputGroup>
                {fieldState.error ? (
                  <FieldError errors={[fieldState.error]} />
                ) : (
                  <FieldDescription>
                    At least {MIN_PASSPHRASE_LENGTH} characters. Four or more unrelated words work
                    well.
                  </FieldDescription>
                )}
              </Field>
            )}
          />
          <Controller
            control={form.control}
            name="confirmPassphrase"
            render={({ field, fieldState }) => (
              <Field invalid={fieldState.invalid}>
                <FieldLabel>Confirm passphrase</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    {...field}
                    type={shown ? "text" : "password"}
                    placeholder="Repeat the passphrase"
                    autoComplete="new-password"
                  />
                  {toggle}
                </InputGroup>
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
        </FieldGroup>

        {mutation.isError && (
          <Alert action="negative" icon={<TriangleAlert />}>
            <AlertTitle>Account not created</AlertTitle>
            <AlertDescription>
              {mutation.error instanceof Error
                ? mutation.error.message
                : "Something went wrong. Try again."}
            </AlertDescription>
          </Alert>
        )}

        <StepFooter>
          <Button
            type="button"
            variant="ghost"
            action="muted"
            size="lg"
            disabled={mutation.isPending || mutation.isSuccess}
            onClick={onBack}
          >
            Back
          </Button>
          <Button
            type="submit"
            size="lg"
            loading={mutation.isPending}
            disabled={mutation.isSuccess}
          >
            Create account
          </Button>
        </StepFooter>
      </form>
    </StepFrame>
  );
}

/** `count` distinct, ascending indexes in `[0, total)`, drawn with the Web Crypto RNG. */
function pickPositions(total: number, count: number): number[] {
  const pool = Array.from({ length: total }, (_, i) => i);
  const random = crypto.getRandomValues(new Uint32Array(count));
  // Partial Fisher–Yates: the first `count` slots become the sample.
  for (let i = 0; i < count; i++) {
    const j = i + (random[i] % (total - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count).sort((a, b) => a - b);
}
