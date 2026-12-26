-- On a large table build it by hand with CREATE INDEX CONCURRENTLY first, then mark this migration
-- as applied (docs/data.md#migrations).
-- CreateIndex
CREATE INDEX "idx_payment_expired_until" ON "payment"("arbitrate_by") WHERE (status = 'expired'::payment_status);
