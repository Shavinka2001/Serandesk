-- CreateTable
CREATE TABLE "room" (
    "id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "room_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "room_property_id_idx" ON "room"("property_id");

-- AddForeignKey
ALTER TABLE "room" ADD CONSTRAINT "room_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One room name per property, compared without regard to case.
--
-- The authority for the rule, not a second opinion: the API also checks for an
-- existing name before inserting, but two concurrent submissions of the same
-- name both pass that check, and only this index decides which one stands. The
-- loser surfaces as P2002 and is reported to the person as a duplicate.
--
-- Scoped to the property, so "Room 01" at one property does not block "Room 01"
-- at another - including at another business.
--
-- Expression indexes cannot be expressed in the Prisma schema, so this is raw
-- SQL. `lower()` is immutable in Postgres, which is what makes it indexable.
CREATE UNIQUE INDEX "room_one_name_per_property"
  ON "room" ("property_id", lower("name"));
