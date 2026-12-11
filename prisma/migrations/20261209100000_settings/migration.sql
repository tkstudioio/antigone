-- CreateTable
CREATE TABLE "setting" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "fee_bps" INTEGER NOT NULL,
    "fee_address_action_id" INTEGER,
    "updated_at" TIMESTAMP(6) NOT NULL,

    CONSTRAINT "setting_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey
ALTER TABLE "setting" ADD CONSTRAINT "setting_fee_address_action_id_fkey" FOREIGN KEY ("fee_address_action_id") REFERENCES "signed_action"("id") ON DELETE SET NULL ON UPDATE CASCADE;
