import { Eyebrow as DsEyebrow, H2, Lead } from "@tkstudio/design-system";

import { cn } from "@/lib/utils";

/** Small uppercase label above a title (the DS eyebrow, muted): the landing page's eyebrow. */
export function Eyebrow({ className, ...props }: React.ComponentProps<"p">) {
  return <DsEyebrow className={cn("text-muted-foreground", className)} {...props} />;
}

type SectionProps = React.ComponentProps<"section"> & {
  /** The feature's name; leave it out where the title stands alone. */
  label?: string;
  title: string;
  lead?: string;
};

/** A landing page section: Cinzel title and lead, then its content. */
export function Section({ label, title, lead, className, children, ...props }: SectionProps) {
  return (
    <section className={cn("scroll-mt-16 py-20 md:py-28", className)} {...props}>
      <div className="mx-auto max-w-6xl px-4 sm:px-8">
        <header className="max-w-3xl space-y-4">
          {label ? <Eyebrow>{label}</Eyebrow> : null}
          <H2 className="text-balance sm:text-4xl">{title}</H2>
          {lead ? <Lead className="text-pretty text-muted-foreground">{lead}</Lead> : null}
        </header>
        {children}
      </div>
    </section>
  );
}
