-- AlterTable
ALTER TABLE "payment" ADD COLUMN     "fee_action_id" INTEGER;

-- AddForeignKey
ALTER TABLE "payment" ADD CONSTRAINT "payment_fee_action_id_fkey" FOREIGN KEY ("fee_action_id") REFERENCES "signed_action"("id") ON DELETE SET NULL ON UPDATE CASCADE;
