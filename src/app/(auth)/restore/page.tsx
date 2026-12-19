"use client";

import { useState } from "react";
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
  Textarea,
  Typography,
} from "@tkstudio/design-system";
import { useRestoreAccountForm, useRestoreAccountMutation } from "@/hooks/accounts";

function ShowToggle({ shown, onToggle }: { shown: boolean; onToggle: () => void }) {
  return (
    <InputGroupAddon>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        action="muted"
        aria-label={shown ? "Hide passphrase" : "Show passphrase"}
        aria-pressed={shown}
        onClick={onToggle}
      >
        {shown ? <EyeOff /> : <Eye />}
      </Button>
    </InputGroupAddon>
  );
}

export default function RestorePage() {
  const form = useRestoreAccountForm();
  const mutation = useRestoreAccountMutation();
  const [shown, setShown] = useState(false);

  return (
    <div className="flex w-full flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Typography as="h1" variant="h2" className="text-balance">
          Restore account
        </Typography>
        <Muted className="text-pretty">
          Rebuild your key on this device from your 12-word seed phrase and passphrase.
        </Muted>
      </div>

      <form
        className="flex w-full flex-col gap-8"
        onSubmit={form.handleSubmit((values) =>
          mutation.mutate(values, {
            onSuccess: () => form.reset(),
          })
        )}
      >
        <FieldGroup className="gap-6">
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
                  placeholder="word1 word2 word3 …"
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                />
                {fieldState.invalid ? (
                  <FieldError errors={[fieldState.error]} />
                ) : (
                  <FieldDescription>The 12 words, in order, separated by spaces.</FieldDescription>
                )}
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
                  <ShowToggle shown={shown} onToggle={() => setShown((v) => !v)} />
                </InputGroup>
                {fieldState.invalid ? (
                  <FieldError errors={[fieldState.error]} />
                ) : (
                  <FieldDescription>
                    The same one you chose at creation: a different passphrase derives a different
                    key.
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
                    autoComplete="off"
                  />
                  <ShowToggle shown={shown} onToggle={() => setShown((v) => !v)} />
                </InputGroup>
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
          <Controller
            control={form.control}
            name="username"
            render={({ field, fieldState }) => (
              <Field invalid={fieldState.invalid}>
                <FieldLabel>Username</FieldLabel>
                <Input {...field} placeholder="Username" autoComplete="off" />
                {fieldState.invalid ? (
                  <FieldError errors={[fieldState.error]} />
                ) : (
                  <FieldDescription>Shown in your merchant dashboard.</FieldDescription>
                )}
              </Field>
            )}
          />
        </FieldGroup>

        {mutation.isError && (
          <Alert action="negative" icon={<TriangleAlert />}>
            <AlertTitle>Account not restored</AlertTitle>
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
