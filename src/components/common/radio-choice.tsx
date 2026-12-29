import { Badge, RadioGroupItem } from "@tkstudio/design-system";

/** One choice of a radio group: a bordered row that lights up when selected. */
export function RadioChoice({
  value,
  title,
  badge,
  hint,
  children,
}: {
  value: string;
  title: string;
  badge?: string;
  hint?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-4 transition-colors hover:bg-muted/50 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5">
      <RadioGroupItem value={value} className="mt-0.5" />
      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="flex items-center gap-2">
          <span className="font-sans-medium text-foreground">{title}</span>
          {badge && (
            <Badge variant="soft" action="positive">
              {badge}
            </Badge>
          )}
        </span>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
        {children}
      </span>
    </label>
  );
}
