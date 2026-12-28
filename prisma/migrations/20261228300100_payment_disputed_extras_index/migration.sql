-- On a large table build it by hand with CREATE INDEX CONCURRENTLY first, then mark this migration
-- as applied (docs/data.md#migrations).
-- CreateIndex
CREATE INDEX "idx_payment_disputed_extras" ON "payment"("id") WHERE (disputed_extras IS NOT NULL);
