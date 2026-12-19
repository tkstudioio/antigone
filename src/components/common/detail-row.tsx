import { cn } from "@/lib/utils";

/** A label/value list: wrap `DetailRow`s in it. */
export function DetailList({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <dl className={cn("flex flex-col divide-y divide-border", className)}>{children}</dl>;
}

/** One row of a `DetailList`: the label on the left (above the value on narrow screens). */
export function DetailRow({
  label,
  children,
  mono = false,
}: {
  label: string;
  children: React.ReactNode;
  /** Keys, addresses and ids. */
  mono?: boolean;
}) {
  return (
    <div className="flex flex-col gap-0.5 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
      <dt className="shrink-0 text-sm text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "min-w-0 text-sm break-words text-foreground sm:text-right",
          mono && "font-mono text-xs break-all"
        )}
      >
        {children}
      </dd>
    </div>
  );
}
