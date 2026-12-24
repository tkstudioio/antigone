"use client";

import { useEffect, useRef, useState } from "react";
import { Button, toast } from "@tkstudio/design-system";
import { CheckIcon, CopyIcon } from "lucide-react";

/**
 * A button that copies `value` to the clipboard. Icon-only with a toast by default; with
 * `showLabel` a small "Copy" button that flips to "Copied" in place (no toast).
 */
export function CopyButton({
  value,
  label,
  successText = "Copied",
  showLabel = false,
  text = "Copy",
  className,
}: {
  value: string;
  /** Accessible name, e.g. "Copy payment link". */
  label: string;
  successText?: string;
  /** Show "Copy" / "Copied" next to the icon instead of a toast. */
  showLabel?: boolean;
  /** The visible label with `showLabel`. */
  text?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      if (showLabel) {
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 2000);
      } else {
        toast.success(successText);
      }
    } catch {
      toast.error("Could not copy to the clipboard");
    }
  }

  return (
    <Button
      type="button"
      variant="ghost"
      action="muted"
      size={showLabel ? "sm" : "icon-sm"}
      aria-label={label}
      className={className}
      onClick={copy}
    >
      {copied ? <CheckIcon className="text-positive-text" /> : <CopyIcon />}
      {showLabel && <span aria-live="polite">{copied ? successText : text}</span>}
    </Button>
  );
}
