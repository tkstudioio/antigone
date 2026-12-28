import type { ExtraCoin } from "@/lib/backend/mutations-sync";
import { outpointOf } from "@/lib/contract/coins";
import { ENDS, type CoinFate, type PastCoin } from "@/lib/contract/history";

// The other payments of a customer who paid twice, as the merchant's page shows them: the coins the gateway
// lists, held against the ones this browser reads on the network. NO server-only import.

/**
 * `refundable`: live on the network. `review`: the same, but the customer reported a problem with it.
 * `stuck`: the network shows that nothing here can move it. `unchecked`: not known (yet).
 */
export type ExtraState = "refundable" | "review" | "stuck" | "unchecked";
export type ExtraPayment = ExtraCoin & { state: ExtraState };

/** What the network says about the funded coins of a payment. */
export type ExtraFacts = { fates: Record<string, CoinFate>; underReview: ExtraCoin[] };

const STATES: Partial<Record<CoinFate, ExtraState>> = {
  live: "refundable",
  expired: "stuck",
  asset: "stuck",
  unrolled: "stuck",
};

/**
 * The live coins in the disputed contract that are not the payment's own: the customer can report a problem
 * with each payment, and the gateway does not list these. `own`: the outpoint the gateway follows, which
 * may still be the coin from before its own report. None is named while the payment's own is not known.
 */
export function extrasUnderReview(history: PastCoin[], own: string | null): ExtraCoin[] {
  const find = (outpoint: string) => history.find((c) => outpointOf(c.coin) === outpoint);
  let mine = own ? find(own) : undefined;
  if (mine?.fate === "dispute") mine = find(`${mine.coin.arkTxId}:0`);
  if (!mine || ["unknown", "renew", "dispute"].includes(mine.fate)) return [];
  return history
    .filter((c) => c !== mine && c.at === "disputed" && c.funded && c.fate === "live")
    .map(({ coin }) => ({ outpoint: outpointOf(coin), value: coin.value }));
}

/**
 * `extras`: the ones still there, which the notices count. `rows`: the same and the one whose refund dialog
 * is open (`refunding`), as the dialog lives in its row and must outlast the coin to show its result.
 */
export function extraPayments(
  listed: ExtraCoin[],
  network: ExtraFacts | undefined,
  refunding: ExtraPayment | null
): { extras: ExtraPayment[]; rows: ExtraPayment[] } {
  // As `pickExtraCoin`: a coin is an extra only next to another one, still live or ended.
  const fates = Object.values(network?.fates ?? {});
  const another = fates.filter((f) => f === "live" || ENDS.includes(f)).length > 1;
  const live = (state: ExtraState): ExtraState =>
    another ? state : fates.includes("unknown") ? "unchecked" : "stuck";
  const extras: ExtraPayment[] = [
    ...listed.flatMap((extra) => {
      const fate = network?.fates[extra.outpoint];
      // Paid out or given back, or moved into the disputed contract as another coin.
      if (fate && (fate === "dispute" || ENDS.includes(fate))) return [];
      const state = (fate && STATES[fate]) ?? "unchecked";
      return [{ ...extra, state: fate === "live" ? live(state) : state }];
    }),
    ...(network?.underReview ?? []).map((extra) => ({ ...extra, state: live("review") })),
  ];
  const kept = refunding && !extras.some((extra) => extra.outpoint === refunding.outpoint);
  return { extras, rows: kept ? [...extras, refunding] : extras };
}
