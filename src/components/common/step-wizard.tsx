import { Muted, Typography } from "@tkstudio/design-system";

import { cn } from "@/lib/utils";

/** One bar per step that fills when reached, `aria-current="step"` on the current one (1-based). */
export function Stepper({
  labels,
  current,
  ariaLabel,
}: {
  labels: readonly string[];
  current: number;
  ariaLabel: string;
}) {
  return (
    <nav aria-label={ariaLabel} className="flex-1">
      <ol className="grid auto-cols-fr grid-flow-col gap-2">
        {labels.map((label, i) => {
          const n = i + 1;
          const done = n < current;
          const active = n === current;
          return (
            <li
              key={label}
              aria-current={active ? "step" : undefined}
              className="flex flex-col gap-2"
            >
              <span aria-hidden className="h-1 overflow-hidden rounded-full bg-muted">
                <span
                  className={cn(
                    "block h-full origin-left rounded-full bg-primary-text transition-transform duration-700 ease-out motion-reduce:transition-none",
                    done || active ? "scale-x-100" : "scale-x-0"
                  )}
                />
              </span>
              <span
                className={cn(
                  "text-xs whitespace-nowrap transition-colors duration-500",
                  active ? "font-semibold text-heading" : "text-muted-foreground max-sm:sr-only"
                )}
              >
                {label}
                <span className="sr-only">
                  {done ? " (done)" : active ? " (current step)" : ""}
                </span>
              </span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

const ENTER =
  "duration-500 ease-out fill-mode-both motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-4";

/**
 * Same frame for every step: a one-line title and hint, then the body, eased in one by one. Render
 * each step as its own element (or give it a `key`) so that it eases in.
 */
export function StepFrame({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Typography as="h1" variant="h2" className={cn("text-balance", ENTER)}>
          {title}
        </Typography>
        <Muted className={cn("text-pretty delay-75", ENTER)}>{description}</Muted>
      </div>
      <div className={cn("flex flex-col gap-8 delay-150", ENTER)}>{children}</div>
    </div>
  );
}

/** Back on the left, the primary action on the right; stacked (primary first) on mobile. */
export function StepFooter({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between [&>button:only-child]:sm:ml-auto [&>button:last-child]:max-sm:w-full [&>div]:max-sm:w-full">
      {children}
    </div>
  );
}
