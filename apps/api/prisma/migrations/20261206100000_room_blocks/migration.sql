-- Room blocks: nights a room is taken off sale without a guest - a repair,
-- the owner's own stay, anything else the desk names.
--
-- Additive only: one new type and one new table. No existing row changes.

-- CreateEnum
CREATE TYPE "room_block_reason" AS ENUM ('MAINTENANCE', 'OWNER_USE', 'OTHER');

-- CreateTable
CREATE TABLE "room_block" (
    "id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    -- The same half-open pair as a booking: [start_date, end_date) are the
    -- nights held, and end_date is the first night free again.
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "reason" "room_block_reason" NOT NULL,
    "note" TEXT,
    "request_key" TEXT NOT NULL,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "room_block_pkey" PRIMARY KEY ("id")
);

-- At least one night.
ALTER TABLE "room_block"
  ADD CONSTRAINT "room_block_end_after_start" CHECK ("end_date" > "start_date");

-- A note is trimmed, never blank and short; "Other" always says what it is.
ALTER TABLE "room_block"
  ADD CONSTRAINT "room_block_note_shape" CHECK (
    "note" IS NULL
    OR (btrim("note") = "note" AND "note" <> '' AND char_length("note") <= 120)
  ),
  ADD CONSTRAINT "room_block_note_for_other" CHECK (
    "reason" <> 'OTHER' OR "note" IS NOT NULL
  );

-- CreateIndex
CREATE INDEX "room_block_room_id_start_date_idx" ON "room_block"("room_id", "start_date");

-- CreateIndex
-- One submission, once: a retry reads back the block the first attempt made.
CREATE UNIQUE INDEX "room_block_one_per_request_key" ON "room_block"("property_id", "request_key");

-- AddForeignKey
ALTER TABLE "room_block" ADD CONSTRAINT "room_block_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_block" ADD CONSTRAINT "room_block_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "room"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_block" ADD CONSTRAINT "room_block_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- No room is blocked twice for one night. btree_gist is already installed by
-- the bookings migration.
--
-- A block and a booking never share a night either, but that spans two
-- tables, which no constraint can hold: every writer of either takes the
-- room's row lock and checks the other table in the same transaction.
ALTER TABLE "room_block"
  ADD CONSTRAINT "room_block_one_per_night"
  EXCLUDE USING gist (
    "room_id" WITH =,
    daterange("start_date", "end_date", '[)') WITH &&
  );
