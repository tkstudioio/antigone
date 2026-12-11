-- AlterTable
ALTER TABLE "payment" ADD COLUMN     "coin_outpoint" TEXT,
ADD COLUMN     "contract_leaves" TEXT,
ADD COLUMN     "dispute_script" TEXT,
ADD COLUMN     "paid_amount" INTEGER;

