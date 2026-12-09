-- DropIndex
DROP INDEX "idx_webhook_delivery_event";

-- CreateIndex
CREATE UNIQUE INDEX "uq_webhook_delivery_attempt" ON "webhook_delivery"("event_id", "attempt");

