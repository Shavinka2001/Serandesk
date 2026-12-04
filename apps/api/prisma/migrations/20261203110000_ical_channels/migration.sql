-- iCal channel sync: each room's calendar exported as a feed, and the
-- channels' own feeds imported as bookings.
--
-- Additive only. Existing rooms get an export token from the column default
-- as the column is added; existing bookings are untouched (they have no feed).

-- ---------------------------------------------------------------------------
-- Export: one secret token per room.
-- ---------------------------------------------------------------------------
--
-- The token is the whole of the access control on a room's exported calendar,
-- because Airbnb, Booking.com, Agoda and Expedia fetch it with no session and
-- no credential of ours. Two v4 UUIDs with the dashes taken out: 64 hex
-- characters, 244 random bits, from PostgreSQL's own strong generator - so it
-- needs no extension and every new room gets one without the application
-- having to remember to write it.
--
-- The calendar carries no guest names, only the nights that are taken.
ALTER TABLE "room"
  ADD COLUMN "ical_export_token" TEXT NOT NULL
  DEFAULT (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''));

CREATE UNIQUE INDEX "room_ical_export_token_key" ON "room"("ical_export_token");

-- ---------------------------------------------------------------------------
-- Import: a channel's calendar for one room.
-- ---------------------------------------------------------------------------

-- CreateTable
CREATE TABLE "channel_feed" (
    "id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    -- Which channel this calendar belongs to. Reuses the booking source type,
    -- so an imported stay is recorded as coming from exactly that channel.
    "channel" "booking_source" NOT NULL,
    -- The channel's export address, as the owner pasted it.
    "url" TEXT NOT NULL,
    -- When the feed was last read and applied without an error.
    "last_synced_at" TIMESTAMP(3),
    -- When a read was last attempted, successful or not.
    "last_attempt_at" TIMESTAMP(3),
    -- Why the last attempt failed, in a sentence. NULL after a success.
    "last_error" TEXT,
    -- Stays in the channel's calendar that could not be imported because the
    -- room is already taken for one of their nights here. Rewritten on every
    -- successful sync, so it always describes the latest read.
    "conflicts" JSONB NOT NULL DEFAULT '[]',
    "created_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "channel_feed_pkey" PRIMARY KEY ("id")
);

-- A direct booking has no channel, so there is no direct calendar to import.
ALTER TABLE "channel_feed"
  ADD CONSTRAINT "channel_feed_not_direct"
  CHECK ("channel" <> 'DIRECT');

-- One calendar address is added to a room once.
CREATE UNIQUE INDEX "channel_feed_room_id_url_key" ON "channel_feed"("room_id", "url");

-- AddForeignKey
ALTER TABLE "channel_feed" ADD CONSTRAINT "channel_feed_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "room"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_feed" ADD CONSTRAINT "channel_feed_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Imported bookings.
-- ---------------------------------------------------------------------------
--
-- An imported stay is an ordinary booking row - so the exclusion constraint
-- guards it exactly as it guards one typed at the desk - with two more facts:
-- the feed it came from, and that feed's own id for the event (its UID), which
-- is how the next read recognises the same stay rather than adding it again.
ALTER TABLE "booking"
  ADD COLUMN "channel_feed_id" UUID,
  ADD COLUMN "external_uid" TEXT;

-- One booking per event per feed.
CREATE UNIQUE INDEX "booking_one_per_feed_event" ON "booking"("channel_feed_id", "external_uid");

-- Removing a feed keeps the rows it brought in as a record. The application
-- cancels the ones still to come first, since nothing would ever update them
-- again; this only stops the delete from taking history with it.
ALTER TABLE "booking" ADD CONSTRAINT "booking_channel_feed_id_fkey" FOREIGN KEY ("channel_feed_id") REFERENCES "channel_feed"("id") ON DELETE SET NULL ON UPDATE CASCADE;
