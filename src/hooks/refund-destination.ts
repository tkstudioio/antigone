"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useDebounceValue } from "usehooks-ts";

import type { OperatorInfo } from "@/lib/ark/operator";
import { LIGHTNING_ENABLED } from "@/lib/lightning/config";
import {
  lookUpArkadeAddress,
  parseRefundInput,
  type RefundDestination,
} from "@/lib/refund-destination";

export type RefundField = {
  text: string;
  setText(text: string): void;
  state:
    | { kind: "empty" }
    | { kind: "invalid"; message: string }
    | { kind: "looking" }
    /** `from`: the Lightning address that gave it. */
    | { kind: "arkade"; address: string; from: string | null }
    | { kind: "lightning"; address: string };
  /** What to register; null while the text cannot be used yet, and the payment waits. */
  destination: RefundDestination | null;
};

/**
 * The optional refund address typed before paying. `initial` is the one of an attempt this browser already
 * started. A Lightning address is asked for its Arkade address; without one it is only remembered here.
 */
export function useRefundField(operator: OperatorInfo | undefined, initial: string): RefundField {
  const [typed, setText] = useState<string | null>(null);
  const text = typed ?? initial;
  const input = operator ? parseRefundInput(text, operator, LIGHTNING_ENABLED) : null;
  const asked = input?.kind === "lightning" ? input.address : null;
  const [settled] = useDebounceValue(asked, 400);
  const lookup = useQuery({
    queryKey: ["refund-destination", asked, operator?.signerPubkey],
    enabled: asked !== null && asked === settled,
    queryFn: () =>
      input?.kind === "lightning" && operator ? lookUpArkadeAddress(input, operator) : null,
    staleTime: 60_000,
    retry: false,
  });

  const field = (state: RefundField["state"], destination: RefundDestination | null) => ({
    text,
    setText,
    state,
    destination,
  });
  if (!input || input.kind === "empty") return field({ kind: "empty" }, {});
  if (input.kind === "invalid") return field(input, null);
  if (input.kind === "arkade") {
    return field({ ...input, from: null }, { address: input.address });
  }
  const { address } = input;
  if (lookup.isPending) return field({ kind: "looking" }, null);
  return lookup.data
    ? field({ kind: "arkade", address: lookup.data, from: address }, { address: lookup.data })
    : field({ kind: "lightning", address }, { lightning: address });
}
