-- AlterTable
ALTER TABLE "payment" ADD COLUMN     "buyer_action_id" INTEGER;

-- AddForeignKey
ALTER TABLE "payment" ADD CONSTRAINT "payment_buyer_action_id_fkey" FOREIGN KEY ("buyer_action_id") REFERENCES "signed_action"("id") ON DELETE SET NULL ON UPDATE CASCADE;
