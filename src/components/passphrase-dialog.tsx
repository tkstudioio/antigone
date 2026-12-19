"use client";

import { useState } from "react";
import { Eye, EyeOff, LockKeyhole } from "lucide-react";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldError,
  FieldLabel,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@tkstudio/design-system";

type PassphraseDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  submitLabel?: string;
  pending?: boolean;
  /** Error message (e.g. "Wrong passphrase") shown below the field. */
  error?: string | null;
  onSubmit: (passphrase: string) => void;
  /** If false, the dialog cannot be closed without entering the passphrase (e.g. unlock). */
  dismissable?: boolean;
  /** Optional secondary action (e.g. "Sign out") shown next to submit. */
  secondaryLabel?: string;
  onSecondary?: () => void;
  /** Optional block shown under the header (e.g. who is being unlocked). */
  header?: React.ReactNode;
};

/** Passphrase input with a show toggle; the error (e.g. "Wrong passphrase") shows once, under it. */
export function PassphraseField({
  value,
  onChange,
  error,
  autoFocus,
}: {
  value: string;
  onChange: (value: string) => void;
  error?: string | null;
  autoFocus?: boolean;
}) {
  const [shown, setShown] = useState(false);

  return (
    <Field invalid={Boolean(error)}>
      <FieldLabel>Passphrase</FieldLabel>
      <InputGroup>
        <InputGroupInput
          type={shown ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Your passphrase"
          autoComplete="off"
          autoFocus={autoFocus}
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
      {error && <FieldError errors={[{ message: error }]} />}
    </Field>
  );
}

/**
 * Internal form: holds the passphrase state. It lives only while the dialog is
 * open (Radix unmounts the content on close), so the passphrase does not stay in
 * memory once closed.
 */
function PassphraseForm({
  title,
  description,
  submitLabel,
  pending,
  error,
  onSubmit,
  secondaryLabel,
  onSecondary,
  header,
  dismissable,
}: Omit<PassphraseDialogProps, "open" | "onOpenChange">) {
  const [passphrase, setPassphrase] = useState("");

  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (passphrase.length === 0 || pending) return;
        onSubmit(passphrase);
      }}
    >
      <DialogHeader>
        <span
          aria-hidden
          className="flex size-10 items-center justify-center rounded-md bg-primary/10 text-primary-text [&_svg]:size-5"
        >
          <LockKeyhole />
        </span>
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>

      {header}

      <PassphraseField value={passphrase} onChange={setPassphrase} error={error} autoFocus />

      <DialogFooter>
        {secondaryLabel && onSecondary ? (
          <Button
            type="button"
            variant="ghost"
            action="muted"
            disabled={pending}
            onClick={onSecondary}
          >
            {secondaryLabel}
          </Button>
        ) : (
          dismissable && (
            <DialogClose asChild>
              <Button type="button" variant="ghost" action="muted" disabled={pending}>
                Cancel
              </Button>
            </DialogClose>
          )
        )}
        <Button type="submit" loading={pending} disabled={passphrase.length === 0}>
          {submitLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function PassphraseDialog({
  open,
  onOpenChange,
  dismissable = true,
  submitLabel = "Confirm",
  pending = false,
  ...formProps
}: PassphraseDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} dismissible={dismissable}>
      <DialogContent showCloseButton={dismissable} className="sm:max-w-md">
        <PassphraseForm
          {...formProps}
          dismissable={dismissable}
          submitLabel={submitLabel}
          pending={pending}
        />
      </DialogContent>
    </Dialog>
  );
}
