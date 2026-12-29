import type { Received } from "@/lib/contract/history";

// When the "New payment" dialog may say "Paid". Pure. The gateway chooses everything it answers, the
// payment's id included, so the sale is what the merchant typed and when: the amount and the click.

/** The sale as this browser knows it. */
export type Sale = {
  /** What the merchant typed (or the items' total). */
  amount: number;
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
  /** `amount`: the VERIFIED contract's, equal to the typed one. */
  | { kind: "paid"; amount: number };

type Verification =
  | {
      status: "loading" | "no-contract" | "locked" | "identity-mismatch" | "error" | "blocked";
    }
  | { status: "verified"; amount: number };

const HOLD = "Don't hand over the goods";

/**
 * What the dialog may say about the sale. `paid` needs, all together: the gateway reporting it, the
 * very payment that was created, a contract verified with the merchant's key for exactly the typed
 * amount, no other sale of this session already counted on that contract, and the whole amount on the
 * network since the sale started (`receivedState`).
 */
export function checkSale(input: {
  sale: Sale;
  /** What the create call answered. */
  created: { id: string; amount: number | null };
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
  if (created.amount !== sale.amount) {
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
  if (v.status === "verified" && v.amount !== sale.amount) {
    return problem(`The customer was asked for another amount than yours. ${HOLD}.`);
  }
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
