-- AlterTable
ALTER TABLE "webhook_event" ADD COLUMN "sequence" INTEGER;

-- Number the events already written, per payment, in the order of the changes.
UPDATE "webhook_event" AS e
SET "sequence" = n."sequence"
FROM (
    SELECT "id", row_number() OVER (PARTITION BY "payment_id" ORDER BY "created_at", "id") AS "sequence"
    FROM "webhook_event"
) AS n
WHERE n."id" = e."id";

-- CreateIndex
CREATE UNIQUE INDEX "uq_webhook_event_sequence" ON "webhook_event"("payment_id", "sequence");
