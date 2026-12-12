-- AlterTable
ALTER TABLE "payment" ADD COLUMN     "merchant_refund_offer" TEXT,
ADD COLUMN     "refunded_amount" BIGINT;

