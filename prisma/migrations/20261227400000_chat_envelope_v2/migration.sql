-- Dispute chat, envelope v2: the envelope is read only from the signed body
-- (`signed_action.body`), so its unverified copies next to it go away.

-- DropForeignKey
ALTER TABLE "message_key" DROP CONSTRAINT "message_key_message_id_fkey";

-- AlterTable
ALTER TABLE "message" DROP COLUMN "ciphertext";

-- DropTable
DROP TABLE "message_key";
