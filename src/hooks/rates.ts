"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { useNow } from "@/hooks/use-now";
import { backend } from "@/lib/backend";
import { currentRate } from "@/lib/rate/current";
import type { Currency } from "@/lib/rate/money";
import type { VerifiedRate } from "@/lib/rate/rate";

/**
 * Today's rate for `currency`, verified in this browser and re-read every 30 s; null while there is
 * none that is recent enough, and without a currency nothing is requested. For estimates only.
 */
export function useCurrentRate(currency: Currency | null): VerifiedRate | null {
  const quotes = useQuery({
    queryKey: ["rates"],
    enabled: currency !== null,
    queryFn: async () => (await backend.get<{ quotes: unknown }>("/public/rates")).data.quotes,
    refetchInterval: 30_000,
  });
  // Also without a new answer: quotes that grew old stop counting.
  const nowSec = Math.floor(useNow(5_000) / 1000);
  return useMemo(
    () => (currency && quotes.data ? currentRate(currency, quotes.data, nowSec) : null),
    [currency, quotes.data, nowSec]
  );
}
