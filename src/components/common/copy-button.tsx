"use client";

import { Button, toast } from "@tkstudio/design-system";
import { CopyIcon } from "lucide-react";

/** An icon-only button that copies `value` to the clipboard and says so in a toast. */
export function CopyButton({
  value,
  label,
  successText = "Copied",
  className,
}: {
  value: string;
  /** Accessible name, e.g. "Copy payment link". */
  label: string;
  successText?: string;
  className?: string;
}) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(successText);
    } catch {
      toast.error("Could not copy to the clipboard");
    }
  }

  return (
    <Button
      type="button"
      variant="ghost"
      action="muted"
      size="icon-sm"
      aria-label={label}
      className={className}
      onClick={copy}
    >
      <CopyIcon />
    </Button>
  );
}
