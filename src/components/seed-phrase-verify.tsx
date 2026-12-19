"use client";

import { Controller } from "react-hook-form";
import { Eye, TriangleAlert } from "lucide-react";

import { useSeedVerifyForm } from "@/hooks/accounts";
import { cn } from "@/lib/utils";

import { Alert, AlertDescription, AlertTitle, Button, Input } from "@tkstudio/design-system";

const MISMATCH = "mismatch";

/**
 * Backup check: the seed phrase grid with every word masked except `positions`, which become
 * inputs. The comparison is local (the mnemonic never leaves the browser).
 */
export function SeedPhraseVerify({
  words,
  positions,
  onVerified,
  onShowWords,
  onSkip,
}: {
  words: string[];
  positions: number[];
  onVerified: () => void;
  onShowWords: () => void;
  /** Optional step: continue without checking. */
  onSkip?: () => void;
}) {
  const form = useSeedVerifyForm(positions.length);
  const errors = form.formState.errors.words;

  const onSubmit = form.handleSubmit((values) => {
    const wrong = positions.flatMap((position, i) =>
      values.words[i].toLowerCase() === words[position] ? [] : [i]
    );
    if (wrong.length === 0) return onVerified();
    wrong.forEach((i, n) =>
      form.setError(
        `words.${i}`,
        { type: MISMATCH, message: "Does not match" },
        { shouldFocus: n === 0 }
      )
    );
  });

  // One line per invalid input, in grid order, for the summary below the grid.
  const problems = positions.flatMap((position, i) => {
    const error = errors?.[i];
    if (!error) return [];
    return [
      error.type === MISMATCH
        ? `Word #${position + 1} does not match.`
        : `Word #${position + 1} is empty.`,
    ];
  });

  return (
    <form className="flex w-full flex-col gap-6" onSubmit={onSubmit} noValidate>
      <div className="rounded-lg bg-muted p-4">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {words.map((_, position) => {
            const i = positions.indexOf(position);
            if (i === -1) {
              // Masked word: decorative for assistive tech, the inputs carry the meaning.
              return (
                <div
                  key={position}
                  aria-hidden
                  className="flex items-baseline gap-2 rounded-md bg-card px-3 py-2 font-mono text-sm"
                >
                  <span className="w-5 text-right text-xs text-muted-foreground tabular-nums select-none">
                    {position + 1}
                  </span>
                  <span className="tracking-widest text-muted-foreground/60 select-none">
                    ••••••
                  </span>
                </div>
              );
            }
            return (
              <Controller
                key={position}
                control={form.control}
                name={`words.${i}`}
                render={({ field, fieldState }) => (
                  <label
                    className={cn(
                      "flex items-center gap-2 rounded-md bg-primary/10 py-1 pr-1 pl-3 font-mono text-sm ring-1 ring-primary",
                      fieldState.invalid && "bg-negative/10 ring-negative"
                    )}
                  >
                    <span className="w-5 shrink-0 text-right text-xs font-semibold tabular-nums">
                      {position + 1}
                    </span>
                    <span className="sr-only">Word #{position + 1}</span>
                    <Input
                      {...field}
                      aria-invalid={fieldState.invalid}
                      aria-describedby={fieldState.invalid ? "seed-verify-problems" : undefined}
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      enterKeyHint={i === positions.length - 1 ? "done" : "next"}
                      mono
                      autoFocus={i === 0}
                      className="min-w-0 flex-1 px-2"
                    />
                  </label>
                )}
              />
            );
          })}
        </div>
      </div>

      {problems.length > 0 && (
        <Alert action="negative" id="seed-verify-problems" icon={<TriangleAlert />}>
          <AlertTitle>Check your written copy</AlertTitle>
          <AlertDescription>
            <ul>
              {problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      <div className="flex flex-col gap-3">
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
          <Button type="button" variant="ghost" action="muted" size="lg" onClick={onShowWords}>
            <Eye />
            Show the words again
          </Button>
          <Button type="submit" size="lg" loading={form.formState.isSubmitting}>
            Continue
          </Button>
        </div>
        {onSkip && (
          <Button
            type="button"
            variant="link"
            action="muted"
            size="sm"
            className="self-center"
            onClick={onSkip}
          >
            Skip for now
          </Button>
        )}
      </div>
    </form>
  );
}
