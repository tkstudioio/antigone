import { PrintedRow } from "@/components/printed-order";
import { formatWhen } from "@/components/receipt-presentation";
import { amountText, type AmountUnit } from "@/lib/amount-unit";
import { rateText } from "@/lib/rate/current";
import type { Price } from "@/lib/rate/money";
import type { VerifiedRate } from "@/lib/rate/rate";

/**
 * Under the TOTAL of a payment priced in a currency: the figure the total does not show (the exact
 * sats, or the price), and on the receipt the rate it was converted at. Only for a rate this browser
 * verified: with any other the total stands alone.
 */
export function PaymentAmountRows({
  price,
  amount,
  unit,
  rate = null,
}: {
  price: Price;
  amount: number;
  unit: AmountUnit;
  /** The verified rate of the payment; null leaves it out. */
  rate?: VerifiedRate | null;
}) {
  const perBitcoin = rate ? rateText(price.currency, rate) : null;
  return (
    <>
      {unit === "currency" ? (
        <PrintedRow label="In bitcoin">
          {amountText({ price: null, amount, unit: "sats" })}
        </PrintedRow>
      ) : (
        <PrintedRow label="Price">{amountText({ price, amount, unit: "currency" })}</PrintedRow>
      )}
      {perBitcoin && rate && (
        <>
          <PrintedRow label="Exchange rate">{perBitcoin}</PrintedRow>
          <PrintedRow label="Rate fixed">{formatWhen(rate.fixedAt * 1000)}</PrintedRow>
        </>
      )}
    </>
  );
}
