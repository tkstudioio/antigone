-- DropIndex
DROP INDEX "challenge_pubkey_key";

-- CreateIndex
CREATE INDEX "idx_challenge_pubkey" ON "challenge"("pubkey");
