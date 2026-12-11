-- CreateTable
CREATE TABLE "chat" (
    "id" SERIAL NOT NULL,
    "payment_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message" (
    "id" SERIAL NOT NULL,
    "chat_id" INTEGER NOT NULL,
    "sender_pubkey" TEXT NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "prev_hash" TEXT NOT NULL,
    "signed_action_id" INTEGER NOT NULL,
    "sent_at" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message_key" (
    "id" SERIAL NOT NULL,
    "message_id" INTEGER NOT NULL,
    "recipient_pubkey" TEXT NOT NULL,
    "wrapper_pubkey" TEXT NOT NULL,
    "wrapped_cek" TEXT NOT NULL,

    CONSTRAINT "message_key_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "chat_payment_id_key" ON "chat"("payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "message_signed_action_id_key" ON "message"("signed_action_id");

-- CreateIndex
CREATE UNIQUE INDEX "message_chat_id_prev_hash_key" ON "message"("chat_id", "prev_hash");

-- CreateIndex
CREATE UNIQUE INDEX "message_key_message_id_recipient_pubkey_key" ON "message_key"("message_id", "recipient_pubkey");

-- AddForeignKey
ALTER TABLE "chat" ADD CONSTRAINT "chat_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message" ADD CONSTRAINT "message_chat_id_fkey" FOREIGN KEY ("chat_id") REFERENCES "chat"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message" ADD CONSTRAINT "message_signed_action_id_fkey" FOREIGN KEY ("signed_action_id") REFERENCES "signed_action"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_key" ADD CONSTRAINT "message_key_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "message"("id") ON DELETE CASCADE ON UPDATE CASCADE;

