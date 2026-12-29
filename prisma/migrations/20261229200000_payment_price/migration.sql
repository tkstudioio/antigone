-- AlterTable
ALTER TABLE "merchant" ADD COLUMN     "default_currency" TEXT;

-- AlterTable
ALTER TABLE "payment" ADD COLUMN     "currency" TEXT,
ADD COLUMN     "late_rate" TEXT,
ADD COLUMN     "price_value" INTEGER,
ADD COLUMN     "quote_mac" TEXT,
ADD COLUMN     "rate" TEXT,
ALTER COLUMN "amount" DROP NOT NULL,
ALTER COLUMN "fee" DROP NOT NULL;

-- A payment is asked in sats, or priced in a currency and given its sats at registration, all at once.
-- A check passes on NULL, hence the explicit IS NOT NULL. Every existing row is of the first shape.
ALTER TABLE "payment" ADD CONSTRAINT "payment_price_shape" CHECK (
  ("currency" IS NULL AND "price_value" IS NULL AND "amount" IS NOT NULL AND "fee" IS NOT NULL)
  OR (
    "currency" IS NOT NULL AND "currency" IN ('USD', 'EUR') AND "price_value" IS NOT NULL
    AND num_nonnulls("amount", "fee", "rate", "quote_mac") IN (0, 4)
  )
);
