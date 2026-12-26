-- CreateTable
CREATE TABLE "spend_attempt" (
    "action" TEXT NOT NULL,
    "coin" TEXT NOT NULL,
    "payment_id" TEXT NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "last_attempt_at" TIMESTAMP(6) NOT NULL,

    CONSTRAINT "spend_attempt_pkey" PRIMARY KEY ("action","coin")
);

-- CreateIndex
CREATE INDEX "idx_spend_attempt_payment" ON "spend_attempt"("payment_id");

-- CreateIndex
CREATE INDEX "idx_spend_attempt_last" ON "spend_attempt"("last_attempt_at");

-- AddForeignKey
ALTER TABLE "spend_attempt" ADD CONSTRAINT "spend_attempt_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

