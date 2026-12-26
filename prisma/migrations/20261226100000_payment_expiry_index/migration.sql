-- CreateIndex
CREATE INDEX "idx_payment_status_expires" ON "payment"("status", "expires_at");

