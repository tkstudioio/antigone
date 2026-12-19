import { Muted } from "@tkstudio/design-system";

import { cn } from "@/lib/utils";

/** Icon, one sentence and the next action: what a list or card shows when it has nothing. */
export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon: React.ReactNode;
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center gap-3 px-6 py-12 text-center", className)}>
      <span
        aria-hidden
        className="flex size-10 items-center justify-center rounded-md bg-muted text-muted-foreground [&_svg]:size-5"
      >
        {icon}
      </span>
      <div className="flex max-w-md flex-col gap-1">
        <p className="font-sans-medium text-sm text-foreground">{title}</p>
        {description && <Muted className="text-pretty">{description}</Muted>}
      </div>
      {action}
    </div>
  );
}
