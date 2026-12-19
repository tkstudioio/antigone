"use client";

import { useState } from "react";
import Link from "next/link";
import { Controller } from "react-hook-form";
import { Check, Eye, EyeOff, TriangleAlert } from "lucide-react";

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Muted,
  Typography,
} from "@tkstudio/design-system";

import {
  useCreateAccountMutation,
  useCreatePassphraseForm,
  useCreateUsernameForm,
} from "@/hooks/accounts";
import { cn, generateMnemonic } from "@/lib/utils";

import { SeedPhraseVerify } from "@/components/seed-phrase-verify";

type Step = "username" | "backup" | "verify" | "passphrase";

const STEP_LABELS = ["Username", "Seed phrase", "Check", "Passphrase"] as const;

/** Number of seed words the user re-types to prove the backup. */
const VERIFY_WORD_COUNT = 3;

/**
 * Account creation wizard: username → seed phrase backup → backup check → passphrase → signed in.
 * The mnemonic is generated here and only lives in memory; the account is registered, stored
 * (encrypted vault) and signed in at the last step, since the key depends on the passphrase.
 */
export function CreateAccountWizard() {
  const [step, setStep] = useState<Step>("username");
  const [username, setUsername] = useState("");
  const [mnemonic, setMnemonic] = useState("");
  const [positions, setPositions] = useState<number[]>([]);

  const words = mnemonic.split(" ");

  switch (step) {
    case "username":
      return (
        <UsernameStep
          initial={username}
          onSubmit={(value) => {
            setUsername(value);
            // Going back and forward keeps the words already shown: they are only drawn once.
            if (!mnemonic) setMnemonic(generateMnemonic());
            setStep("backup");
          }}
        />
      );
    case "backup":
      return (
        <BackupStep
          words={words}
          onBack={() => setStep("username")}
          onContinue={() => {
            // Fresh random positions on every attempt, so a retry is not a lookup of the last one.
            setPositions(pickPositions(words.length, VERIFY_WORD_COUNT));
            setStep("verify");
          }}
        />
      );
    case "verify":
      return (
        <StepFrame current={3} title="Check your copy" description="Type the highlighted words.">
          <SeedPhraseVerify
            words={words}
            positions={positions}
            onVerified={() => setStep("passphrase")}
            onShowWords={() => setStep("backup")}
            onSkip={() => setStep("passphrase")}
          />
        </StepFrame>
      );
    case "passphrase":
      return (
        <PassphraseStep username={username} mnemonic={mnemonic} onBack={() => setStep("verify")} />
      );
  }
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
    <StepFrame
      current={1}
      title="Choose a username"
      description="It is shown in your merchant dashboard."
    >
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
      current={2}
      title="Write down your seed phrase"
      description="These 12 words, in order, on paper."
    >
      <ol className="grid grid-cols-2 gap-2 rounded-lg bg-muted p-3 sm:grid-cols-3">
        {words.map((word, i) => (
          <li
            key={i}
            className="flex items-baseline gap-2 rounded-md bg-card px-3 py-2 font-mono text-sm"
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
}: {
  username: string;
  mnemonic: string;
  onBack: () => void;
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
      current={4}
      title="Set a passphrase"
      description="You will enter it every time you sign in. It cannot be reset."
    >
      <form
        className="flex w-full flex-col gap-8"
        onSubmit={form.handleSubmit(({ passphrase }) =>
          mutation.mutate({ username, mnemonic, passphrase })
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
                <FieldError errors={[fieldState.error]} />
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

/** Back on the left, the primary action on the right; stacked (primary first) on mobile. */
function StepFooter({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between [&>button:only-child]:sm:ml-auto [&>button:last-child]:max-sm:w-full [&>div]:max-sm:w-full">
      {children}
    </div>
  );
}

/** Stepper: done / current / upcoming, `aria-current="step"` on the current one. */
function Stepper({ current }: { current: number }) {
  return (
    <nav aria-label="Account creation progress">
      <ol className="flex items-center gap-2">
        {STEP_LABELS.map((label, i) => {
          const n = i + 1;
          const done = n < current;
          const active = n === current;
          return (
            <li
              key={label}
              aria-current={active ? "step" : undefined}
              className={cn("flex items-center gap-2", n < STEP_LABELS.length && "flex-1")}
            >
              <span
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums",
                  done && "bg-primary text-primary-foreground",
                  active && "bg-primary/10 text-primary-text ring-1 ring-primary",
                  !done && !active && "bg-muted text-muted-foreground"
                )}
              >
                {done ? <Check className="size-3.5" aria-hidden /> : n}
              </span>
              <span
                className={cn(
                  "text-xs",
                  active ? "font-semibold text-heading" : "hidden text-muted-foreground sm:inline"
                )}
              >
                {label}
                <span className="sr-only">
                  {done ? " (done)" : active ? " (current step)" : ""}
                </span>
              </span>
              {n < STEP_LABELS.length && (
                <span
                  aria-hidden
                  className={cn("hidden h-px flex-1 sm:block", done ? "bg-primary" : "bg-border")}
                />
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** Same frame for every step: progress, a one-line title and hint, then the body. */
function StepFrame({
  current,
  title,
  description,
  children,
}: {
  current: number;
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex w-full flex-col gap-8">
      <Stepper current={current} />
      {/* Keyed by step: each one eases in. */}
      <div
        key={current}
        className="flex flex-col gap-8 duration-300 animate-in fade-in-0 slide-in-from-bottom-2 motion-reduce:animate-none"
      >
        <div className="flex flex-col gap-2">
          <Typography as="h1" variant="h2" className="text-balance">
            {title}
          </Typography>
          <Muted className="text-pretty">{description}</Muted>
        </div>
        {children}
      </div>
    </div>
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
