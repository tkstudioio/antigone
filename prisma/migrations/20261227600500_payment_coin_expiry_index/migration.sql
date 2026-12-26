-- On a large table build it by hand with CREATE INDEX CONCURRENTLY first, then mark this migration
-- as applied (docs/data.md#migrations).
-- CreateIndex
CREATE INDEX "idx_payment_coin_expiry" ON "payment"("vtxo_expires_at") WHERE (coin_outpoint IS NOT NULL);
