-- CreateIndex
CREATE INDEX "idx_payment_merchant_status" ON "payment"("merchant_pubkey", "status");

-- CreateIndex
CREATE INDEX "idx_payment_status_expires" ON "payment"("status", "expires_at");

