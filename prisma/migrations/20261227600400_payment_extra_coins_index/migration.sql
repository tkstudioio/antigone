-- On a large table build it by hand with CREATE INDEX CONCURRENTLY first, then mark this migration
-- as applied (docs/data.md#migrations).
-- CreateIndex
CREATE INDEX "idx_payment_extra_coins" ON "payment"("id") WHERE (extra_coins IS NOT NULL);
