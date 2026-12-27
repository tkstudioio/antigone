-- AlterTable
ALTER TABLE "merchant" ADD COLUMN "webhook_failures" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "webhook_paused_until" TIMESTAMP(6),
ADD COLUMN "webhook_responsive" BOOLEAN NOT NULL DEFAULT false;
