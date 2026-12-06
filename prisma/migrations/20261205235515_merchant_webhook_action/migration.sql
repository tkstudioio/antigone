-- AlterTable
ALTER TABLE "merchant" ADD COLUMN     "webhook_action_id" INTEGER;

-- AddForeignKey
ALTER TABLE "merchant" ADD CONSTRAINT "merchant_webhook_action_id_fkey" FOREIGN KEY ("webhook_action_id") REFERENCES "signed_action"("id") ON DELETE SET NULL ON UPDATE CASCADE;
