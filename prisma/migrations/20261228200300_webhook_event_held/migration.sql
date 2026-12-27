-- AlterTable
ALTER TABLE "webhook_event" ADD COLUMN     "facts" TEXT,
ALTER COLUMN "payload" DROP NOT NULL;
