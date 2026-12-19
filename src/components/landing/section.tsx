import { Eyebrow as DsEyebrow, H2, Lead } from "@tkstudio/design-system";

import { cn } from "@/lib/utils";

/** Small uppercase label above a title (the DS eyebrow, muted): the landing page's eyebrow. */
export function Eyebrow({ className, ...props }: React.ComponentProps<"p">) {
  return <DsEyebrow className={cn("text-muted-foreground", className)} {...props} />;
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
          <H2 className="text-balance sm:text-4xl">{title}</H2>
          <Lead className="text-pretty text-muted-foreground">{lead}</Lead>
        </header>
        {children}
      </div>
    </section>
  );
}
