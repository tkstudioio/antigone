import type { ExtraState } from "@/lib/merchant/extra-payments";
import type { PaymentFlag } from "@/lib/payment-flags";
import type { PaymentStatus } from "@/lib/payment-status";

// The watcher's flags (docs/lifecycle.md#flags) in the merchant's plain words. Flags are never
// cleared, and one can speak of a coin that is no longer the payment's (or never was: anybody can
// send one to the address), so what a flag says depends on where the payment stands now.

export type FlagText = {
  label: string;
  /** One short sentence: what it means and what to do. */
  text: string;
  /** The merchant can do something about it: shown prominently; the rest sits in technical details. */
  actionable: boolean;
};

/** Where the payment stands. */
export type FlagContext = {
  status: PaymentStatus;
  /** Null on a payment priced in a currency until its buyer registers. */
  amount: number | null;
  /** Sats of the payment's own coin, or null before one. */
  paidAmount: number | null;
  /**
   * The extra payments still there, with what the network says of each where this browser read it (not in a
   * list row). Null or left out where not known.
   */
  extraCoins?: readonly { value: number; state?: ExtraState }[] | null;
  /** Everything raised on the payment: one flag can explain another. */
  flags?: readonly PaymentFlag[];
  /** This browser found the payment's own coin, spendable, on the network. Left out where unknown. */
  ownCoinLive?: boolean;
  /** Who reads it (default: the merchant). */
  audience?: "merchant" | "admin";
  /**
   * What a late priced payment was worth when it was detected, both formatted, only from a rate this
   * browser verified (`latePaymentWorth`).
   */
  lateWorth?: { value: string; at: string } | null;
};

/** Each flag on a payment whose own coin raised it. */
const BASE: Record<PaymentFlag, FlagText> = {
  underpaid: {
    label: "Underpaid",
    text: "The customer paid less than the amount. Refund them, or keep what arrived once the review period ends.",
    actionable: true,
  },
  extra_coin: {
    label: "Paid twice",
    text: "More than one payment arrived for this link. Refund the extra one before the review period ends, or it pays out to you.",
    actionable: true,
  },
  carries_asset: {
    label: "Unsupported token",
    text: "Funds arrived with a token attached, so they cannot be paid out or refunded from here: contact support. Do not ship unless the status is Paid.",
    actionable: true,
  },
  coin_at_risk: {
    label: "Arrived close to expiry",
    text: "The funds arrived expired or about to expire on the network. The payment counts as paid only once they are renewed: ship only if its status is Paid.",
    actionable: true,
  },
  unrolled: {
    label: "Funds forced off the network",
    text: "Someone moved these funds out of the Arkade network onto the Bitcoin blockchain. They cannot be paid out, refunded or reviewed from here any more: only you and the customer can move them, together (or whoever runs the network, if dishonest). If you have not shipped, don't; contact support.",
    actionable: true,
  },
  late: {
    label: "Paid late",
    text: "The customer paid after the time to pay had ended. Check that the price still holds before you ship, or refund them.",
    actionable: true,
  },
  bounced: {
    label: "Returned to customer",
    text: "The payment went back to the customer automatically.",
    actionable: false,
  },
  swept: {
    label: "Recovery needed",
    text: "The network expired these funds before they were renewed. Recovering them needs a manual step: contact support.",
    actionable: true,
  },
  unclassified: {
    label: "Unexpected movement",
    text: "The funds moved in a way this page does not recognise. Check the transactions.",
    actionable: false,
  },
  no_watch_data: {
    label: "Not monitored",
    text: "This payment was created before monitoring data was stored, so it is not followed automatically.",
    actionable: false,
  },
  ambiguous_renewal: {
    label: "Needs a manual check",
    text: "The automatic renewal could not be matched to one payment, so monitoring stopped.",
    actionable: false,
  },
  renew_fee: {
    label: "Renewal blocked by a fee",
    text: "A fee was charged for a renewal that cannot be paid yet, so the funds were not renewed.",
    actionable: false,
  },
  renew_overdue: {
    label: "Renewal overdue",
    text: "These funds are close to expiring on the network. Open technical details and press Renew now.",
    actionable: true,
  },
  unspendable: {
    label: "Automatic payout blocked",
    text: "An automatic step on these funds is refused by the rules and will not go through on its own.",
    actionable: false,
  },
  spend_failing: {
    label: "Automatic step failing",
    text: "An automatic payout or return of these funds failed several times in a row. It is still retried and may have gone through since: contact support if the payment stays like this.",
    actionable: true,
  },
  unreadable: {
    label: "Hard to follow",
    text: "This payment's address could not be read in full several times in a row, usually because someone sent it a great many tiny transfers. Its status may be late: check the funds in technical details, and contact support if it stays like this.",
    actionable: true,
  },
  altered: {
    label: "Record changed",
    text: "What the gateway stored about this order is not what you created. Don't ship on what it shows: check the payment with your own records and contact support.",
    actionable: true,
  },
};

const SETTLED: readonly PaymentStatus[] = ["released", "refunded", "resolved"];
/** Flags an extra coin can raise: they can outlive the payment's settlement, with that coin. */
const FROM_EXTRA: readonly PaymentFlag[] = [
  "extra_coin",
  "swept",
  "renew_overdue",
  "spend_failing",
  "unreadable",
];

/**
 * The flag outlives the extra payment, and asking for a refund that only the payment itself can still give
 * would get the good one refunded: so it is asked only for an extra coin that can go back.
 */
function extraCoinText(
  { status, flags = [] }: FlagContext,
  extras: readonly { value: number; state?: ExtraState }[]
): FlagText {
  const any = (state: ExtraState) => extras.some((extra) => extra.state === state);
  const settled = SETTLED.includes(status);
  const check = (text: string, actionable = true) => ({
    label: "Check the extra payment",
    text: `More than one payment arrived for this link${text} Don't refund this payment in its place.`,
    actionable,
  });
  if (extras.length === 0) {
    // One put on-chain is not listed either, and its money is still there.
    return flags.includes("unrolled")
      ? check(
          ", and no extra one can be refunded from here any more. If you did not refund it, it may have been moved onto the Bitcoin blockchain: then only you and the customer can move it, together.",
          !settled
        )
      : check(". There is no extra one to refund from here now.", false);
  }
  // A list row knows only the flags, which do not say whose coin they are about.
  const suspect = flags.includes("carries_asset") || flags.includes("swept");
  const refundable =
    any("refundable") || any("review") || (extras.every((extra) => !extra.state) && !suspect);
  if (!refundable) {
    return any("stuck") && !any("unchecked")
      ? check(", and the extra one cannot be refunded from here: contact support.")
      : check(". The extra one, if it can still go back, has its own Refund extra button.");
  }
  if (status === "refunded") {
    return {
      label: "Another payment left",
      text: "This payment was already refunded, and the extra one is still here. Refund it only if you mean to give that back too.",
      actionable: true,
    };
  }
  if (any("review") && !any("refundable")) {
    return {
      label: "Extra payment under review",
      text: "The customer paid twice and reported a problem with the extra payment, so it is on hold. Refund it with its own Refund extra button.",
      actionable: true,
    };
  }
  return BASE.extra_coin;
}

/** What `flag` tells the merchant about this payment, as it stands now. */
export function flagText(flag: PaymentFlag, payment: FlagContext): FlagText {
  const { status, amount, paidAmount, extraCoins } = payment;
  const base = BASE[flag];
  const full = paidAmount !== null && amount !== null && paidAmount >= amount;
  const unpaid = status === "awaiting_payment" || status === "expired";

  if (!unpaid && full) {
    // The payment's own coin carries the whole amount: the flag speaks of an earlier one.
    if (flag === "underpaid") {
      return {
        label: "Short payment before this one",
        text: "A smaller payment arrived first, then the full amount. This payment is not affected.",
        actionable: false,
      };
    }
    if (flag === "coin_at_risk") {
      return {
        label: "Arrived close to expiry",
        text: "The first funds that arrived were expired or about to expire. This has been solved.",
        actionable: false,
      };
    }
  }
  if (flag === "carries_asset") {
    // `paid` is only ever reached, and kept, by a coin without a token: this one is an extra coin.
    if (status === "paid" || status === "released") {
      return {
        label: "Extra payment with a token",
        text: "An extra payment arrived with a token attached and cannot be refunded or paid out from here. This payment is not affected.",
        actionable: false,
      };
    }
    if (!unpaid) {
      return {
        label: base.label,
        text: "Funds arrived with a token attached, which cannot be moved from here: contact support.",
        actionable: status === "disputed",
      };
    }
  }
  if (flag === "unrolled" && payment.audience === "admin" && !SETTLED.includes(status)) {
    return {
      label: "Funds on-chain",
      text: "A coin of this payment was put on-chain. If it is the disputed one, no verdict, refund or automatic step can move it: only the merchant and the buyer can, by signing together (the operator's key could too, against the rules).",
      actionable: true,
    };
  }
  // The payment's own coin is fine, or already settled it: the flag speaks of another one.
  if (flag === "unrolled" && (payment.ownCoinLive || SETTLED.includes(status))) {
    return {
      label: "Another transfer off the network",
      text: "Another transfer to this payment was moved onto the Bitcoin blockchain and cannot be paid out or refunded from here. This payment is not affected.",
      actionable: false,
    };
  }
  if (flag === "extra_coin" && extraCoins) return extraCoinText(payment, extraCoins);
  const { lateWorth } = payment;
  const told =
    flag === "late" && lateWorth
      ? {
          ...base,
          text: `worth ${lateWorth.value} when it was detected (rate of ${lateWorth.at}). ${base.text}`,
        }
      : base;
  if (SETTLED.includes(status)) {
    const open = FROM_EXTRA.includes(flag) && (!extraCoins || extraCoins.length > 0);
    return { ...told, actionable: told.actionable && open };
  }
  return told;
}

type Flagged = FlagContext & { flags: PaymentFlag[] };

/** The flags the merchant can act on now (`PaymentFlags` shows them prominently). */
export function actionableFlags(payment: Flagged): PaymentFlag[] {
  return payment.flags.filter((flag) => flagText(flag, payment).actionable);
}

/**
 * Whether a payments-list row wants the merchant's attention: an actionable flag, a customer who
 * confirmed the delivery (collect now), or a review to reply to. Computed from the row alone.
 */
export function rowNeedsAttention(
  row: Flagged & { buyerRelease: boolean; altered?: boolean }
): boolean {
  return (
    row.altered === true ||
    actionableFlags(row).length > 0 ||
    row.status === "disputed" ||
    (row.buyerRelease && row.status === "paid")
  );
}
