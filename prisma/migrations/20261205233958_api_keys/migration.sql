-- CreateTable
CREATE TABLE "api_key" (
    "id" SERIAL NOT NULL,
    "merchant_pubkey" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMP(6),
    "revoked_at" TIMESTAMP(6),

    CONSTRAINT "api_key_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "api_key_prefix_key" ON "api_key"("prefix");

-- CreateIndex
CREATE INDEX "idx_api_key_merchant" ON "api_key"("merchant_pubkey");

-- AddForeignKey
ALTER TABLE "api_key" ADD CONSTRAINT "api_key_merchant_pubkey_fkey" FOREIGN KEY ("merchant_pubkey") REFERENCES "account"("pubkey") ON DELETE RESTRICT ON UPDATE CASCADE;
