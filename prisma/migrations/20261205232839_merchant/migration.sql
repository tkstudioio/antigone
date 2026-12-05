-- CreateTable
CREATE TABLE "merchant" (
    "pubkey" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "payout_address" TEXT NOT NULL,
    "webhook_url" TEXT,
    "webhook_secret_enc" TEXT,
    "settings_action_id" INTEGER NOT NULL,
    "suspended_at" TIMESTAMP(6),
    "created_at" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(6) NOT NULL,

    CONSTRAINT "merchant_pkey" PRIMARY KEY ("pubkey")
);

-- AddForeignKey
ALTER TABLE "merchant" ADD CONSTRAINT "merchant_pubkey_fkey" FOREIGN KEY ("pubkey") REFERENCES "account"("pubkey") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "merchant" ADD CONSTRAINT "merchant_settings_action_id_fkey" FOREIGN KEY ("settings_action_id") REFERENCES "signed_action"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
