"use client";

import { useState } from "react";
import Link from "next/link";
import { Controller } from "react-hook-form";
import { Eye, EyeOff, SearchX, TriangleAlert } from "lucide-react";
import {
  Alert,
  AlertDescription,
  Button,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Muted,
  Textarea,
  Typography,
} from "@tkstudio/design-system";
import {
  AccountNotFoundError,
  useRestoreAccountForm,
  useRestoreAccountMutation,
} from "@/hooks/accounts";
import { passphraseProblem } from "@/lib/auth/passphrase";
import { usernameSchema } from "@/validators";

export default function RestorePage() {
  const form = useRestoreAccountForm();
  const mutation = useRestoreAccountMutation();
  const [shown, setShown] = useState(false);
  const [creating, setCreating] = useState(false);
  const [username, setUsername] = useState("");
  const [usernameError, setUsernameError] = useState<string | null>(null);

  const notFound = mutation.error instanceof AccountNotFoundError;
  const fatal = mutation.isError && !notFound;

  // A warning, never a block: these words and passphrase may already hold funds.
  const weakPassphrase = creating && passphraseProblem(form.getValues("passphrase")) !== null;

  const checkWords = () => {
    mutation.reset();
    setCreating(false);
    setUsernameError(null);
  };

  const createAnyway = () => {
    const parsed = usernameSchema.safeParse(username);
    if (!parsed.success) return setUsernameError(parsed.error.issues[0]?.message ?? "Invalid");
    setUsernameError(null);
    mutation.mutate({ ...form.getValues(), username: parsed.data });
  };

  if (notFound || (creating && mutation.isPending)) {
    return (
      <div className="flex w-full flex-col gap-8">
        <div className="flex flex-col gap-4">
          <span
            aria-hidden
            className="flex size-10 items-center justify-center rounded-md bg-warning/10 text-warning-text [&_svg]:size-5"
          >
            <SearchX />
          </span>
          <div className="flex flex-col gap-2">
            <Typography as="h1" variant="h2" className="text-balance">
              No account found
            </Typography>
            <Muted className="text-pretty">
              Nothing matches these words and this passphrase. A typo or a different passphrase
              points to a different account.
            </Muted>
          </div>
        </div>

        {creating ? (
          <form
            className="flex flex-col gap-6"
            onSubmit={(e) => {
              e.preventDefault();
              createAnyway();
            }}
          >
            <Field invalid={Boolean(usernameError)}>
              <FieldLabel>Username</FieldLabel>
              <Input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Username"
                autoComplete="off"
                autoFocus
              />
              {usernameError ? (
                <FieldError errors={[{ message: usernameError }]} />
              ) : (
                <FieldDescription>It is shown in your merchant dashboard.</FieldDescription>
              )}
            </Field>
            {weakPassphrase && (
              <Alert action="warning" icon={<TriangleAlert />}>
                <AlertDescription>
                  This passphrase is easy to guess. For a brand new account, create one with a
                  stronger passphrase instead.
                </AlertDescription>
              </Alert>
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
              <Button type="button" variant="ghost" action="muted" size="lg" onClick={checkWords}>
                Check my words
              </Button>
              <Button type="submit" size="lg" loading={mutation.isPending}>
                Create account
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-col gap-3">
            <Button size="lg" className="w-full" onClick={checkWords} autoFocus>
              Check my words
            </Button>
            <Button
              size="lg"
              variant="outline"
              action="muted"
              className="w-full"
              onClick={() => setCreating(true)}
            >
              Create it anyway
            </Button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex w-full flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Typography as="h1" variant="h2" className="text-balance">
          Restore your account
        </Typography>
        <Muted className="text-pretty">Enter your seed phrase and passphrase.</Muted>
      </div>

      <form
        className="flex w-full flex-col gap-8"
        onSubmit={form.handleSubmit((values) => mutation.mutate(values))}
      >
        <div className="flex flex-col gap-6">
          <Controller
            control={form.control}
            name="mnemonic"
            render={({ field, fieldState }) => (
              <Field invalid={fieldState.invalid}>
                <FieldLabel>Seed phrase</FieldLabel>
                <Textarea
                  {...field}
                  mono
                  rows={3}
                  autoFocus
                  placeholder="word1 word2 word3 …"
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="next"
                  onKeyDown={(e) => {
                    // A seed phrase has no line breaks: Enter moves on instead of adding one.
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      form.setFocus("passphrase");
                    }
                  }}
                />
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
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
                    autoComplete="off"
                  />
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
                </InputGroup>
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
        </div>

        {fatal && (
          <Alert action="negative" icon={<TriangleAlert />}>
            <AlertDescription>
              {mutation.error instanceof Error
                ? mutation.error.message
                : "Something went wrong. Try again."}
            </AlertDescription>
          </Alert>
        )}

        <Button type="submit" size="lg" className="w-full" loading={mutation.isPending}>
          Restore account
        </Button>
      </form>

      <Muted className="text-center">
        <Button variant="link" action="muted" size="sm" asChild>
          <Link href="/login">Back to sign in</Link>
        </Button>
      </Muted>
    </div>
  );
}
