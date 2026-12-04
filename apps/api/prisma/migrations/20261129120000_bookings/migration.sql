-- Bookings: a stay of one room, between two property-local calendar dates.
--
-- Additive only. It creates one table and one extension, and touches no
-- existing row, so the rooms already saved for a live villa survive it.

-- Needed so a GiST index can hold `room_id` (a uuid, compared with =) beside
-- a range (compared with &&) in the same exclusion constraint. Without it,
-- GiST has no operator class for equality on a scalar type.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- CreateTable
CREATE TABLE "booking" (
    "id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "guest_name" TEXT NOT NULL,
    -- DATE, not a timestamp: a stay is a pair of calendar dates in the
    -- property's own time zone, and storing an instant would make the arrival
    -- date of a Colombo booking depend on where the server is standing.
    "arrival_date" DATE NOT NULL,
    "departure_date" DATE NOT NULL,
    -- The client's own id for one submission, so a retry after a lost
    -- response is recognised as the same booking rather than made twice.
    "request_key" TEXT NOT NULL,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "booking_pkey" PRIMARY KEY ("id")
);

-- A stay is at least one night. The service checks this too and answers 400
-- with a sentence; this is here so no other writer can get a nought-night or
-- reversed stay into the table at all.
ALTER TABLE "booking"
  ADD CONSTRAINT "booking_departure_after_arrival"
  CHECK ("departure_date" > "arrival_date");

-- CreateIndex
-- The upcoming list: one property, ordered by arrival.
CREATE INDEX "booking_property_id_arrival_date_idx" ON "booking"("property_id", "arrival_date");

-- CreateIndex
-- One submission, once. A retry of the same request key for the same property
-- is resolved by reading this row back instead of writing a second booking.
CREATE UNIQUE INDEX "booking_one_per_request_key" ON "booking"("property_id", "request_key");

-- AddForeignKey
ALTER TABLE "booking" ADD CONSTRAINT "booking_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking" ADD CONSTRAINT "booking_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "room"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking" ADD CONSTRAINT "booking_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- No room is let twice for the same night.
--
-- The authority for the rule, not a second opinion. The service also reads
-- the availability of a room before inserting, but two concurrent requests
-- both pass that read: only this constraint decides which one stands. The
-- loser raises SQLSTATE 23P01 and is reported to the person as a conflict.
--
-- `[)` is the whole same-day-turnover story. A stay is the half-open interval
-- of its nights, so 1-3 December is [2026-12-01, 2026-12-03): the nights of
-- the 1st and the 2nd. A guest arriving on the 3rd is [2026-12-03, ...),
-- which touches that range without overlapping it, and is allowed.
--
-- Scoped by room_id alone, which is unique across the whole table, so a
-- booking can never reach a room of another property or another business
-- however the request is addressed.
--
-- An exclusion constraint cannot be expressed in the Prisma schema, so this
-- is raw SQL. `daterange(date, date, text)` is immutable, which is what makes
-- it indexable.
ALTER TABLE "booking"
  ADD CONSTRAINT "booking_one_room_per_night"
  EXCLUDE USING gist (
    "room_id" WITH =,
    daterange("arrival_date", "departure_date", '[)') WITH &&
  );
