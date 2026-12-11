-- AlterTable
ALTER TABLE "payment" ADD COLUMN     "extra_coins" TEXT,
ALTER COLUMN "paid_amount" SET DATA TYPE BIGINT;

