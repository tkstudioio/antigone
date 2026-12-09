-- CreateEnum
CREATE TYPE "webhook_event_status" AS ENUM ('pending', 'delivered', 'failed', 'no_endpoint');

-- CreateEnum
CREATE TYPE "webhook_delivery_status" AS ENUM ('delivered', 'retrying', 'failed');

-- CreateTable
CREATE TABLE "webhook_event" (
    "id" TEXT NOT NULL,
    "payment_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "status" "webhook_event_status" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(6),
    "created_at" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_delivery" (
    "id" SERIAL NOT NULL,
    "event_id" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "status" "webhook_delivery_status" NOT NULL,
    "http_status" INTEGER,
    "error" TEXT,
    "next_attempt_at" TIMESTAMP(6),
    "created_at" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_delivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_webhook_event_payment" ON "webhook_event"("payment_id", "created_at");

-- CreateIndex
CREATE INDEX "idx_webhook_event_due" ON "webhook_event"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "idx_webhook_delivery_event" ON "webhook_delivery"("event_id", "attempt");

-- AddForeignKey
ALTER TABLE "webhook_event" ADD CONSTRAINT "webhook_event_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_delivery" ADD CONSTRAINT "webhook_delivery_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "webhook_event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

