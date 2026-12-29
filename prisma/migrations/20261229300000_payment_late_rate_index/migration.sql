-- On a large table build it by hand with CREATE INDEX CONCURRENTLY first, then mark this migration
-- as applied (docs/data.md#migrations).
-- CreateIndex
CREATE INDEX "idx_payment_late_unrated" ON "payment"("id") WHERE ((currency IS NOT NULL) AND (late_rate IS NULL) AND (flag IS NOT NULL));
