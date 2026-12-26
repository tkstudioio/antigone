-- AlterTable
ALTER TABLE "payment" ADD COLUMN     "coin_due_at" TIMESTAMP(6),
ADD COLUMN     "last_synced_at" TIMESTAMP(6),
ADD COLUMN     "read_failures" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "sync_claimed_at" TIMESTAMP(6),
ADD COLUMN     "watched_at" TIMESTAMP(6);
