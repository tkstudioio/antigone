import type { Received } from "@/lib/contract/history";
import type { RateCheck } from "@/lib/rate/check";
import type { Price } from "@/lib/rate/money";

// When the "New payment" dialog may say "Paid". Pure. The gateway chooses everything it answers, the
// payment's id included, so the sale is what the merchant typed and when: the amount (sats, or a price
// in a currency) and the click.

/** The sale as this browser knows it. */
export type Sale = {
  /** What the merchant typed (or the items' total), as the form was submitted: sats or a price. */
  ask: { amount: number } | { price: Price };
  /** This browser's clock when the merchant pressed "Create payment link". */
  startedAtMs: number;
};

/** How far this browser's clock and the network's may disagree. */
export const SALE_CLOCK_TOLERANCE_MS = 5 * 60_000;

/** The earliest time money for this sale can have reached the network. */
export const saleSinceMs = (sale: Sale) => sale.startedAtMs - SALE_CLOCK_TOLERANCE_MS;

export type SaleCheck =
  | { kind: "waiting" }
  | { kind: "checking" }
  | { kind: "problem"; text: string }
  /** `amount`: the VERIFIED contract's sats: the typed ones, or those of the typed price. */
  | { kind: "paid"; amount: number };

type Verification =
  | {
      status: "loading" | "no-contract" | "locked" | "identity-mismatch" | "error" | "blocked";
    }
  | {
      status: "verified";
      amount: number;
      /** The rate of a priced payment (`useMerchantVerification`); null or absent: not checked yet. */
      rateCheck?: RateCheck | null;
    };

const HOLD = "Don't hand over the goods";
const BAD_RATE = `The exchange rate of this payment could not be verified. ${HOLD}.`;
const OTHER_AMOUNT = `The customer was asked for another amount than yours. ${HOLD}.`;

const samePrice = (a: Price | null, b: Price) =>
  a !== null && a.currency === b.currency && a.value === b.value;

/** Why a verified contract is not of this sale, or null while nothing says so. */
function contractProblem(sale: Sale, v: Verification): string | null {
  if (v.status !== "verified") return null;
  if ("amount" in sale.ask) return v.amount === sale.ask.amount ? null : OTHER_AMOUNT;
  const rate = v.rateCheck;
  if (!rate) return null;
  if (rate.status === "bad") return BAD_RATE;
  // The sats follow from the price only through the rate: all three must be the sale's.
  if (rate.status !== "ok" || !samePrice(rate.price, sale.ask.price) || rate.amount !== v.amount) {
    return OTHER_AMOUNT;
  }
  // The buyer registers after the click, so an older rate is another sale's. `fixedAt` is the
  // gateway's clock and the click is this browser's: the same 5 minutes apart as for the money.
  return rate.rate.fixedAt * 1000 >= saleSinceMs(sale) ? null : BAD_RATE;
}

/**
 * What the dialog may say about the sale. `paid` needs, all together: the gateway reporting it, the
 * very payment that was created, a contract verified with the merchant's key for exactly the typed
 * amount (or for the sats of the typed price, at a verified rate no older than the sale), no other sale of this session already counted on that contract, and the whole amount on the
 * network since the sale started (`receivedState`).
 */
export function checkSale(input: {
  sale: Sale;
  /** What the create call answered. */
  created: { id: string; amount: number | null; price: Price | null };
  /** The link it answered is the one of the typed order, for this browser's key (`isRequestedLink`). */
  linkMatches: boolean;
  /** The gateway no longer has the payment as this merchant's, or refuses its record (`isGone`). */
  gone: boolean;
  /** What the gateway answers now for that id; undefined until it does. */
  detail: { id: string; status: string } | undefined;
  verification: Verification;
  received: Received | undefined;
  networkError: boolean;
  /** Another sale was already counted as paid on this contract (`createSaleBook`). */
  alreadyCounted: boolean;
}): SaleCheck {
  const { sale, created, detail, verification: v, received } = input;
  const problem = (text: string): SaleCheck => ({ kind: "problem", text });
  // A priced payment has no sats until its buyer registers: its price is what must be the typed one.
  const asCreated =
    "amount" in sale.ask
      ? created.amount === sale.ask.amount
      : samePrice(created.price, sale.ask.price);
  if (!asCreated) {
    return problem(
      `The gateway created this payment for another amount. ${HOLD}: create it again.`
    );
  }
  if (!input.linkMatches) {
    return problem(
      `The gateway answered with a link for another order. Don't show it: create the payment again.`
    );
  }
  if (input.gone) {
    return problem(
      `This payment is no longer yours, or its record was changed after you created it. ${HOLD}: cancel the sale with the customer and create it again.`
    );
  }
  if (!detail) return { kind: "waiting" };
  if (detail.id !== created.id) {
    return problem(`The gateway answered with another payment. ${HOLD}.`);
  }
  const wrong = contractProblem(sale, v);
  if (wrong) return problem(wrong);
  if (detail.status !== "paid" && detail.status !== "released") return { kind: "waiting" };

  switch (v.status) {
    case "loading":
      return { kind: "checking" };
    case "locked":
      return problem(`Unlock your account to check it. ${HOLD} yet.`);
    case "identity-mismatch":
      return problem(
        `You are signed in to another account than the one unlocked here, so it can't be checked. ${HOLD} yet.`
      );
    case "error":
      return problem(
        `The check could not be completed. Open the payment to try again. ${HOLD} yet.`
      );
    case "no-contract":
    case "blocked":
      return problem(`This payment did not pass the safety check. ${HOLD}: open it to see why.`);
  }
  if ("price" in sale.ask && !v.rateCheck) return { kind: "checking" };
  if (input.alreadyCounted) {
    return problem(`The gateway shows the money of an earlier sale. ${HOLD}.`);
  }
  if (received && received.state !== "none") return { kind: "paid", amount: v.amount };
  if (received?.old) {
    return problem(
      `The money on the network is older than this sale: it paid another one. ${HOLD}.`
    );
  }
  if (input.networkError) {
    return problem(`The network could not be reached from this browser. ${HOLD} yet.`);
  }
  return { kind: "checking" };
}

/**
 * Which sale each contract was counted for, for as long as the page lives: two sales of the same
 * amount minutes apart cannot both be shown paid by one customer's money.
 */
export function createSaleBook() {
  const counted = new Map<string, Sale>();
  return {
    isCounted: (address: string, sale: Sale) =>
      counted.has(address) && counted.get(address) !== sale,
    count: (address: string, sale: Sale) => {
      if (!counted.has(address)) counted.set(address, sale);
    },
  };
}
