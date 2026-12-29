import { Amount } from "@tkstudio/design-system";

import { cn } from "@/lib/utils";

export type StatusHeroTone = "positive" | "warning" | "negative" | "primary" | "muted";

const SURFACE: Record<StatusHeroTone, string> = {
  positive: "border-positive/30 bg-positive/10",
  warning: "border-warning/30 bg-warning/10",
  negative: "border-negative/30 bg-negative/10",
  primary: "border-primary/30 bg-primary/10",
  muted: "border-border bg-muted",
};

const ICON: Record<StatusHeroTone, string> = {
  positive: "bg-positive/15 text-positive-text",
  warning: "bg-warning/15 text-warning-text",
  negative: "bg-negative/15 text-negative-text",
  primary: "bg-primary/15 text-primary-text",
  muted: "bg-background text-muted-foreground",
};

/**
 * The top block of a detail page: one tone, one icon, what is happening (`title`), what happens
 * next (`description`) and the amount it is about. `actions` holds the one thing to do now;
 * `children` is extra content under the text (a QR, a link). It is a live region: when a polled
 * status flips, the new state is announced.
 */
export function StatusHero({
  tone,
  icon,
  title,
  description,
  amount,
  amountLabel,
  amountNote,
  actions,
  children,
  className,
}: {
  tone: StatusHeroTone;
  icon: React.ReactNode;
  title: React.ReactNode;
  /** One line: what happens next. */
  description?: React.ReactNode;
  /** Integer sats, already formatted with `formatPrice()`. */
  amount?: string;
  /** A short caption above the amount, e.g. "You receive". */
  amountLabel?: string;
  /** A line under the amount: its sats, or its value in the payment's currency. */
  amountNote?: string | null;
  actions?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      role="status"
      aria-live="polite"
      className={cn("flex flex-col gap-5 rounded-lg border p-5 sm:p-6", SURFACE[tone], className)}
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-4">
          <span
            aria-hidden
            className={cn(
              "flex size-11 shrink-0 items-center justify-center rounded-full [&_svg]:size-5",
              ICON[tone]
            )}
          >
            {icon}
          </span>
          <div className="flex min-w-0 flex-col gap-1">
            <p className="text-lg leading-snug font-sans-semibold text-balance text-foreground">
              {title}
            </p>
            {description && (
              <p className="text-sm text-pretty text-muted-foreground">{description}</p>
            )}
          </div>
        </div>
        {amount && (
          <div className="flex shrink-0 flex-col sm:items-end">
            {amountLabel && <span className="text-xs text-muted-foreground">{amountLabel}</span>}
            <Amount>{amount}</Amount>
            {amountNote && (
              <span className="text-sm text-muted-foreground tabular-nums">{amountNote}</span>
            )}
          </div>
        )}
      </div>
      {children}
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </section>
  );
}
