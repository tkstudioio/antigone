import { Field, FieldDescription, FieldLabel } from "@tkstudio/design-system";

import { cn } from "@/lib/utils";

const ROW =
  "grid gap-x-10 gap-y-3 border-t border-border px-5 py-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]";

/**
 * One setting of a card: what it is on the left, its control on the right (stacked below `lg`).
 * Every row shares the same columns, so labels, inputs and buttons line up. `group` is for a
 * control that is a labelled `Field` of its own (a group of choices): the title is then plain text.
 */
export function SettingRow({
  title,
  description,
  invalid,
  disabled,
  error,
  control,
  action,
  group = false,
}: {
  title: string;
  description: React.ReactNode;
  invalid?: boolean;
  disabled?: boolean;
  error?: React.ReactNode;
  control: React.ReactNode;
  action?: React.ReactNode;
  group?: boolean;
}) {
  const body = (
    <div className="flex min-w-0 flex-col gap-2">
      <div className={cn("grid items-center gap-2", action && "sm:grid-cols-[minmax(0,1fr)_7rem]")}>
        {control}
        {action}
      </div>
      {error}
    </div>
  );
  if (group) {
    return (
      <div className={ROW}>
        <div className="flex flex-col gap-1">
          <p aria-hidden className="text-sm font-sans-medium text-foreground">
            {title}
          </p>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
        {body}
      </div>
    );
  }
  return (
    <Field invalid={invalid} disabled={disabled} className={ROW}>
      <div className="flex flex-col gap-1">
        <FieldLabel>{title}</FieldLabel>
        <FieldDescription>{description}</FieldDescription>
      </div>
      {body}
    </Field>
  );
}
