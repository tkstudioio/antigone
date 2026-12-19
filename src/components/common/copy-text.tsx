"use client";

import { CopyButton } from "@/components/common/copy-button";
import { cn } from "@/lib/utils";

/** A long mono value (key, address, txid), truncated, with a copy button. */
export function CopyText({
  value,
  label,
  className,
}: {
  value: string;
  label: string;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex max-w-full items-center gap-1", className)}>
      <span className="truncate font-mono text-xs text-muted-foreground" title={value}>
        {value}
      </span>
      <CopyButton value={value} label={`Copy ${label}`} />
    </span>
  );
}
