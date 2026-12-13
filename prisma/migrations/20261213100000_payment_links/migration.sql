-- AlterTable
ALTER TABLE "merchant" ADD COLUMN     "default_link_ttl_action_id" INTEGER,
ADD COLUMN     "default_link_ttl_minutes" INTEGER;

-- AlterTable
ALTER TABLE "payment" ALTER COLUMN "success_url" DROP NOT NULL,
ALTER COLUMN "cancel_url" DROP NOT NULL;

-- AddForeignKey
ALTER TABLE "merchant" ADD CONSTRAINT "merchant_default_link_ttl_action_id_fkey" FOREIGN KEY ("default_link_ttl_action_id") REFERENCES "signed_action"("id") ON DELETE SET NULL ON UPDATE CASCADE;

