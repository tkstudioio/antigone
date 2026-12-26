-- On a large table build it by hand with CREATE INDEX CONCURRENTLY first, then mark this migration
-- as applied (docs/data.md#migrations).
-- CreateIndex
CREATE INDEX "idx_payment_coin_due" ON "payment"("coin_due_at") WHERE (coin_due_at IS NOT NULL);
