-- CreateEnum
CREATE TYPE "payment_status" AS ENUM ('created', 'awaiting_payment', 'paid', 'released', 'refunded', 'disputed', 'resolved', 'expired');

-- CreateTable
CREATE TABLE "payment" (
    "id" TEXT NOT NULL,
    "merchant_pubkey" TEXT NOT NULL,
    "reference" TEXT,
    "nonce" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "fee" INTEGER NOT NULL,
    "fee_bps" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "metadata" TEXT,
    "success_url" TEXT NOT NULL,
    "cancel_url" TEXT NOT NULL,
    "status" "payment_status" NOT NULL DEFAULT 'created',
    "buyer_pubkey" TEXT,
    "buyer_refund_address" TEXT,
    "contract_address" TEXT,
    "contract_params" TEXT,
    "artifact" TEXT NOT NULL,
    "disputed_artifact" TEXT NOT NULL,
    "claim_at" TIMESTAMP(6),
    "arbitrate_by" TIMESTAMP(6),
    "expires_at" TIMESTAMP(6) NOT NULL,
    "paid_at" TIMESTAMP(6),
    "settled_at" TIMESTAMP(6),
    "txids" TEXT,
    "verdict" TEXT,
    "vtxo_expires_at" TIMESTAMP(6),
    "last_renewed_at" TIMESTAMP(6),
    "buyer_release_psbt" TEXT,
    "dispute_reason" TEXT,
    "dispute_action_id" INTEGER,
    "verdict_action_id" INTEGER,
    "flag" TEXT,
    "idempotency_key" TEXT,
    "request_hash" TEXT,
    "created_at" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(6) NOT NULL,

    CONSTRAINT "payment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_payment_merchant" ON "payment"("merchant_pubkey", "created_at");

-- CreateIndex
CREATE INDEX "idx_payment_status" ON "payment"("status");

-- CreateIndex
CREATE UNIQUE INDEX "payment_merchant_pubkey_idempotency_key_key" ON "payment"("merchant_pubkey", "idempotency_key");

-- AddForeignKey
ALTER TABLE "payment" ADD CONSTRAINT "payment_merchant_pubkey_fkey" FOREIGN KEY ("merchant_pubkey") REFERENCES "merchant"("pubkey") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment" ADD CONSTRAINT "payment_dispute_action_id_fkey" FOREIGN KEY ("dispute_action_id") REFERENCES "signed_action"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment" ADD CONSTRAINT "payment_verdict_action_id_fkey" FOREIGN KEY ("verdict_action_id") REFERENCES "signed_action"("id") ON DELETE SET NULL ON UPDATE CASCADE;
