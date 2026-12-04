-- Booking cancellation.
--
-- Additive, and safe on a table that already holds bookings: the new status
-- column carries a default, so every existing row reads as CONFIRMED - which
-- is what every booking written before this existed was.
--
-- A cancelled booking is kept, not deleted. It still holds its request key, so
-- a retry of the submission that made it answers with that same (cancelled)
-- booking rather than quietly booking the room again; and it is the record of
-- what happened to the guest's stay.

-- CreateEnum
CREATE TYPE "booking_status" AS ENUM ('CONFIRMED', 'CANCELLED');

-- AlterTable
ALTER TABLE "booking"
  ADD COLUMN "status" "booking_status" NOT NULL DEFAULT 'CONFIRMED',
  ADD COLUMN "cancelled_at" TIMESTAMP(3),
  ADD COLUMN "cancelled_by_user_id" UUID;

-- AddForeignKey
ALTER TABLE "booking"
  ADD CONSTRAINT "booking_cancelled_by_user_id_fkey"
  FOREIGN KEY ("cancelled_by_user_id") REFERENCES "user"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- A cancelled booking says when it was cancelled, and a confirmed one does
-- not. The person who cancelled it is not required: the account may since
-- have been deleted, and a booking a channel withdrew had no person at all.
ALTER TABLE "booking"
  ADD CONSTRAINT "booking_cancelled_has_time"
  CHECK (("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL));

-- No room is let twice for one night - among the stays that still stand.
--
-- The same rule as before, made partial: a cancelled stay stops holding its
-- nights, so the room can be let again for them. Dropped and recreated in one
-- migration, which Prisma runs in one transaction, so there is no moment at
-- which the table has no rule at all.
ALTER TABLE "booking" DROP CONSTRAINT "booking_one_room_per_night";

ALTER TABLE "booking"
  ADD CONSTRAINT "booking_one_room_per_night"
  EXCLUDE USING gist (
    "room_id" WITH =,
    daterange("arrival_date", "departure_date", '[)') WITH &&
  )
  WHERE ("status" = 'CONFIRMED');
