-- AlterTable
ALTER TABLE "payment" ADD COLUMN     "payout_action_id" INTEGER;

-- AddForeignKey
ALTER TABLE "payment" ADD CONSTRAINT "payment_payout_action_id_fkey" FOREIGN KEY ("payout_action_id") REFERENCES "signed_action"("id") ON DELETE SET NULL ON UPDATE CASCADE;
