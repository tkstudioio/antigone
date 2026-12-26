-- On a large table build it by hand with CREATE INDEX CONCURRENTLY first, then mark this migration
-- as applied (docs/data.md#migrations).
-- CreateIndex
CREATE INDEX "idx_payment_expired_coin" ON "payment"("id") WHERE ((status = 'expired'::payment_status) AND (coin_outpoint IS NOT NULL));
