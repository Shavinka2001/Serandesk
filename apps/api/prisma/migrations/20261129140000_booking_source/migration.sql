-- Where a booking came from, and the channel's own confirmation number.
--
-- Additive only, and safe on a table that already holds bookings: the column
-- carries a default, so every existing row reads as DIRECT - which is what a
-- booking taken at the desk before this existed actually was.
--
-- These are recorded by hand. Nothing here talks to a channel: no credential,
-- no import, no reconciliation. Live channel syncing is a later milestone, and
-- `channel_reference` is deliberately a plain string rather than a foreign key
-- to anything, so it cannot grow into a half-built integration by accident.

-- CreateEnum
CREATE TYPE "booking_source" AS ENUM (
  'DIRECT',
  'AIRBNB',
  'BOOKING_COM',
  'AGODA',
  'EXPEDIA',
  'OTHER'
);

-- AlterTable
ALTER TABLE "booking"
  ADD COLUMN "source" "booking_source" NOT NULL DEFAULT 'DIRECT',
  ADD COLUMN "channel_reference" TEXT;

-- A direct booking has no channel, so it can have no channel confirmation
-- number. The interface only offers the field for the other sources; this is
-- what makes it true of the data whatever calls the API.
ALTER TABLE "booking"
  ADD CONSTRAINT "booking_direct_has_no_channel_reference"
  CHECK ("source" <> 'DIRECT' OR "channel_reference" IS NULL);

-- Absent is NULL, never an empty or blank string: two ways to say "no
-- reference" would have to be told apart by every reader of this column.
ALTER TABLE "booking"
  ADD CONSTRAINT "booking_channel_reference_not_blank"
  CHECK ("channel_reference" IS NULL OR btrim("channel_reference") <> '');
