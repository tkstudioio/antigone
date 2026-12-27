import { ChevronRight } from "lucide-react";

import { Medallion } from "@/components/common/ticket";

export type Choice<T extends string> = {
  value: T;
  label: string;
  hint: string;
  icon: React.ReactNode;
};

/** The first question of a dialog wizard: one row per answer; a click goes on. */
export function ChoiceList<T extends string>({
  options,
  onChoose,
}: {
  options: readonly Choice<T>[];
  onChoose: (value: T) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      {options.map(({ value, label, hint, icon }) => (
        <button
          key={value}
          type="button"
          onClick={() => onChoose(value)}
          className="flex cursor-pointer items-center gap-3 rounded-lg border border-border bg-card p-4 text-left transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <Medallion>{icon}</Medallion>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="font-sans-medium text-foreground">{label}</span>
            <span className="text-xs text-muted-foreground">{hint}</span>
          </span>
          <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </button>
      ))}
    </div>
  );
}
