-- Room prices: what a night costs in each room, seasons with prices of their
-- own, and a bill whose room charge was worked out from them.
--
-- Additive only: new nullable or defaulted columns and two new tables. No
-- existing row changes meaning: a room has no price until the owner sets one,
-- and every existing bill keeps the room charge typed into it.

-- AlterTable
ALTER TABLE "property" ADD COLUMN "rate_currency" TEXT NOT NULL DEFAULT 'LKR';
ALTER TABLE "property"
  ADD CONSTRAINT "property_rate_currency_known" CHECK ("rate_currency" IN ('LKR', 'USD'));

-- AlterTable
ALTER TABLE "room" ADD COLUMN "nightly_rate" INTEGER;
-- A price is a positive amount in minor units, at most 10,000,000.00.
ALTER TABLE "room"
  ADD CONSTRAINT "room_nightly_rate_range" CHECK (
    "nightly_rate" IS NULL OR ("nightly_rate" > 0 AND "nightly_rate" <= 1000000000)
  );

-- AlterTable
ALTER TABLE "bill" ADD COLUMN "room_from_prices" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "rate_season" (
    "id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    -- Half-open like a stay: [start_date, end_date) are the nights priced.
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rate_season_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "rate_season"
  ADD CONSTRAINT "rate_season_end_after_start" CHECK ("end_date" > "start_date"),
  ADD CONSTRAINT "rate_season_name_shape" CHECK (
    btrim("name") = "name" AND "name" <> '' AND char_length("name") <= 40
  );

-- CreateTable
CREATE TABLE "season_rate" (
    "season_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "amount" INTEGER NOT NULL,

    CONSTRAINT "season_rate_pkey" PRIMARY KEY ("season_id","room_id")
);

ALTER TABLE "season_rate"
  ADD CONSTRAINT "season_rate_amount_range" CHECK ("amount" > 0 AND "amount" <= 1000000000);

-- CreateIndex
CREATE INDEX "rate_season_property_id_start_date_idx" ON "rate_season"("property_id", "start_date");

-- AddForeignKey
ALTER TABLE "rate_season" ADD CONSTRAINT "rate_season_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_season" ADD CONSTRAINT "rate_season_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "season_rate" ADD CONSTRAINT "season_rate_season_id_fkey" FOREIGN KEY ("season_id") REFERENCES "rate_season"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "season_rate" ADD CONSTRAINT "season_rate_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "room"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Seasons of one villa never share a night, so every night has one price.
-- btree_gist is already installed by the bookings migration.
ALTER TABLE "rate_season"
  ADD CONSTRAINT "rate_season_one_per_night"
  EXCLUDE USING gist (
    "property_id" WITH =,
    daterange("start_date", "end_date", '[)') WITH &&
  );
