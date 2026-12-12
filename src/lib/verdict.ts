export type VerdictSplit = {
  merchant: number;
  buyer: number;
  fee: number;
  outputs: ("merchant" | "buyer" | "fee")[];
};

/**
 * The split of a coin between the merchant and the buyer, mirroring `buildSpend("arbitrate")` (the
 * arbiter's verdict on a disputed coin) and `buildSpend("partialRefund")` (merchant and buyer
 * agree, either contract), which share one layout and the same share rules (spend.ts):
 * outputs `[merchant m, buyer V − F − m, fee F]`, a zero leg omitted.
 *
 * Dust rule (nothing is folded or rounded; the arbiter must choose a valid split): a leg that is
 * not 0 must be above `dust`; m may not exceed `amount − fee` unless the buyer gets 0 and the
 * surplus V − amount is at most `dust` (then the merchant takes the surplus); both legs 0 is
 * refused (the coin is only the fee). `amount` (the contract's) is optional: without it the m
 * cap is not checked.
 */
export function computeVerdictSplit(input: {
  value: number;
  fee: number;
  dust: number;
  buyerAmount: number;
  amount?: number;
}): VerdictSplit {
  const { value, fee, dust, buyerAmount: buyer, amount } = input;
  for (const n of [value, fee, dust, buyer, ...(amount === undefined ? [] : [amount])]) {
    if (!Number.isSafeInteger(n) || n < 0)
      throw new RangeError("amounts must be non-negative integers");
  }
  if (buyer > value - fee)
    throw new RangeError("buyer amount exceeds the coin value minus the fee");
  const merchant = value - fee - buyer;
  if (merchant === 0 && buyer === 0)
    throw new RangeError("the coin is only the fee: nothing to split");
  if (merchant !== 0 && merchant <= dust)
    throw new RangeError("merchant share is at or below dust");
  if (buyer !== 0 && buyer <= dust) throw new RangeError("buyer share is at or below dust");
  if (amount !== undefined && merchant > amount - fee && !(buyer === 0 && value - amount <= dust)) {
    throw new RangeError("merchant share is above the payment amount minus the fee");
  }
  const outputs: VerdictSplit["outputs"] = [];
  if (merchant > 0) outputs.push("merchant");
  if (buyer > 0) outputs.push("buyer");
  outputs.push("fee");
  return { merchant, buyer, fee, outputs };
}
