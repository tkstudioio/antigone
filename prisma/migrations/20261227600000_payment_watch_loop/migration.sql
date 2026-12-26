-- AlterTable
ALTER TABLE "payment" ADD COLUMN     "coin_due_at" TIMESTAMP(6),
ADD COLUMN     "last_synced_at" TIMESTAMP(6),
ADD COLUMN     "sync_claimed_at" TIMESTAMP(6),
ADD COLUMN     "watched_at" TIMESTAMP(6);

-- CreateIndex
CREATE INDEX "idx_payment_coin_due" ON "payment"("coin_due_at");

-- CreateIndex
CREATE INDEX "idx_payment_status_synced" ON "payment"("status", "last_synced_at");

