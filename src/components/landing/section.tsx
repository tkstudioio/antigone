import { cn } from "@/lib/utils";

/** Small uppercase label above a title (mono, muted): the landing page's eyebrow. */
export function Eyebrow({ className, children, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      className={cn("font-mono text-xs tracking-widest text-muted-foreground uppercase", className)}
      {...props}
    >
      {children}
    </p>
  );
}

/** Two-digit index ("01", "02", …) used by the numbered lists of the landing page. */
export function indexLabel(index: number) {
  return String(index + 1).padStart(2, "0");
}

type SectionProps = React.ComponentProps<"section"> & {
  /** Section number shown in the eyebrow ("02"). */
  number: string;
  label: string;
  title: string;
  lead: string;
};

/** A landing page section: numbered eyebrow, Cinzel title and lead, then its content. */
export function Section({
  number,
  label,
  title,
  lead,
  className,
  children,
  ...props
}: SectionProps) {
  return (
    <section className={cn("scroll-mt-20 py-20 md:py-28", className)} {...props}>
      <div className="mx-auto max-w-6xl px-4 sm:px-8">
        <header className="max-w-3xl space-y-4">
          <Eyebrow>
            {number} <span aria-hidden>—</span> {label}
          </Eyebrow>
          <h2 className="font-serif text-3xl leading-tight font-semibold text-balance sm:text-4xl">
            {title}
          </h2>
          <p className="text-lg text-pretty text-muted-foreground">{lead}</p>
        </header>
        {children}
      </div>
    </section>
  );
}
