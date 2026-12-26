// When the merchant's browser may say "Paid". Pure: the gateway's status alone never is enough.

type Received = "held" | "settled" | "none";

/**
 * The gateway reports it and the network agrees (`receivedState`): the whole amount is in the
 * contract, or was there and left it by a payout (or by a refund the merchant's own key signed).
 */
export function isConfirmedPaid(status: string, received: Received | undefined): boolean {
  return (
    (status === "paid" || status === "released") && (received === "held" || received === "settled")
  );
}

/** Why a reported payment cannot be confirmed here, or null while the check is still running. */
export function reportedPaidProblem(
  verification:
    "loading" | "no-contract" | "locked" | "identity-mismatch" | "error" | "blocked" | "verified",
  networkError: boolean
): string | null {
  switch (verification) {
    case "loading":
      return null;
    case "verified":
      return networkError
        ? "The network could not be reached from this browser. Don't hand over the goods yet."
        : null;
    case "locked":
      return "Unlock your account to check it. Don't hand over the goods yet.";
    case "identity-mismatch":
      return "You are signed in to another account than the one unlocked here, so it can't be checked.";
    case "error":
      return "The check could not be completed. Open the payment to try again before you hand over the goods.";
    case "no-contract":
    case "blocked":
      return "This payment did not pass the safety check. Don't hand over the goods: open it to see why.";
  }
}
