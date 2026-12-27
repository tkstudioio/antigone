-- CreateTable
CREATE TABLE "signed_nonce" (
    "nonce" TEXT NOT NULL,
    "expires_at" TIMESTAMP(6) NOT NULL,

    CONSTRAINT "signed_nonce_pkey" PRIMARY KEY ("nonce")
);

-- CreateIndex
CREATE INDEX "idx_signed_nonce_expires_at" ON "signed_nonce"("expires_at");
