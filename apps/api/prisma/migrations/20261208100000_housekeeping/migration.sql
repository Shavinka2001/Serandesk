-- Housekeeping: whether each room is ready for a guest, and a role for the
-- people who make it so.
--
-- Additive only. Every existing room starts CLEAN, the state the desk has
-- been assuming all along; the next check-out marks a room DIRTY.

-- A new role. Not used in this migration, so it is safe inside its
-- transaction.
ALTER TYPE "membership_role" ADD VALUE 'HOUSEKEEPING';

-- CreateEnum
CREATE TYPE "housekeeping_status" AS ENUM ('DIRTY', 'CLEANING', 'CLEAN');

-- AlterTable
ALTER TABLE "room"
  ADD COLUMN "housekeeping_status" "housekeeping_status" NOT NULL DEFAULT 'CLEAN',
  ADD COLUMN "housekeeping_changed_at" TIMESTAMP(3),
  ADD COLUMN "housekeeping_changed_by_id" UUID,
  ADD COLUMN "housekeeping_note" TEXT;

-- A note is trimmed text of 1 to 200 characters; no note is NULL, not "".
ALTER TABLE "room"
  ADD CONSTRAINT "room_housekeeping_note_shape" CHECK (
    "housekeeping_note" IS NULL OR (
      "housekeeping_note" = btrim("housekeeping_note")
      AND char_length("housekeeping_note") BETWEEN 1 AND 200
    )
  );

-- AddForeignKey
ALTER TABLE "room"
  ADD CONSTRAINT "room_housekeeping_changed_by_id_fkey"
  FOREIGN KEY ("housekeeping_changed_by_id") REFERENCES "user"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
