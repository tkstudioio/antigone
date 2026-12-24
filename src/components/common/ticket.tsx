import { useId } from "react";

import { cn } from "@/lib/utils";

/**
 * A `DialogContent` that looks like the mobile app's: the page colour, so a `Ticket` stands out on
 * it, and below `sm` a sheet that rises from the bottom edge.
 */
export const SHEET_DIALOG = cn(
  "bg-background sm:max-w-md",
  "max-sm:top-auto max-sm:bottom-0 max-sm:max-w-full max-sm:translate-y-0 max-sm:rounded-t-3xl max-sm:rounded-b-none",
  "max-sm:border-x-0 max-sm:border-b-0 max-sm:pb-[max(1.5rem,env(safe-area-inset-bottom))]",
  "max-sm:duration-300 max-sm:data-[state=closed]:slide-out-to-bottom max-sm:data-[state=open]:slide-in-from-bottom"
);

/** The round tinted icon of the mobile app. */
export function Medallion({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary-text [&_svg]:size-4.5",
        className
      )}
    >
      {children}
    </span>
  );
}

/**
 * The paper receipt of the mobile app: a medallion over the top edge, `TicketSection`s split by
 * perforations and a torn bottom edge. It expects the page colour behind it (`SHEET_DIALOG`).
 * `medallion` replaces the default one built from `icon`.
 */
export function Ticket({
  icon,
  medallion,
  children,
}: {
  icon?: React.ReactNode;
  medallion?: React.ReactNode;
  children: React.ReactNode;
}) {
  const tear = useId();
  return (
    <div className="relative mt-8">
      <div className="absolute inset-x-0 -top-8 z-10 flex justify-center">
        <span className="rounded-full bg-card">
          {medallion ?? <Medallion className="size-16 [&_svg]:size-6">{icon}</Medallion>}
        </span>
      </div>
      <div className="rounded-t-xl border border-b-0 border-border bg-card pt-8">{children}</div>
      <svg aria-hidden className="block h-2 w-full">
        <defs>
          <pattern id={tear} width="12" height="8" patternUnits="userSpaceOnUse">
            <path d="M0 0L6 6L12 0" className="fill-card stroke-border" />
          </pattern>
        </defs>
        <rect width="100%" height="8" fill={`url(#${tear})`} />
      </svg>
    </div>
  );
}

/** One part of a `Ticket`; every part but the first is torn off along a perforation. */
export function TicketSection({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className="group/part relative px-5 py-5">
      <div aria-hidden className="absolute inset-x-0 top-0 group-first/part:hidden">
        <span className="absolute -top-2 -left-px h-4 w-2 rounded-r-full border border-l-0 border-border bg-background" />
        <span className="absolute -top-2 -right-px h-4 w-2 rounded-l-full border border-r-0 border-border bg-background" />
        <span className="absolute inset-x-3 top-0 border-t border-dashed border-input" />
      </div>
      <div className={cn("flex flex-col gap-3", className)}>{children}</div>
    </div>
  );
}

/** A label and its value on one line of a `Ticket`. */
export function TicketRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-6 text-sm">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right font-sans-medium break-words text-foreground">
        {children}
      </dd>
    </div>
  );
}
