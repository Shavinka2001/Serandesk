-- Guest check-in: who actually arrived for a stay, as the desk records them.
--
-- Additive only: one new table and one new type. No existing row changes.
--
-- One row per booking, keyed by the booking itself, so a stay can be checked
-- in once. Correcting a detail afterwards updates this row; it never adds a
-- second one.
--
-- This holds identity documents. The audit trail records that a check-in
-- happened and who did it, never the document number; and the API only
-- returns it to the Owner and Reception of the business the stay belongs to.

-- CreateEnum
CREATE TYPE "identity_document" AS ENUM ('PASSPORT', 'NATIONAL_ID', 'DRIVING_LICENCE');

-- CreateTable
CREATE TABLE "guest_check_in" (
    "booking_id" UUID NOT NULL,
    -- The lead guest, as on their document.
    "full_name" TEXT NOT NULL,
    -- ISO 3166-1 alpha-2, upper case.
    "nationality" TEXT NOT NULL,
    "document_type" "identity_document" NOT NULL,
    -- Upper case, inner spaces collapsed, as the desk typed it.
    "document_number" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "adults" INTEGER NOT NULL,
    "children" INTEGER NOT NULL DEFAULT 0,
    -- The names of the rest of the party: a JSON array of strings.
    "companions" JSONB NOT NULL DEFAULT '[]',
    "notes" TEXT,
    -- When the guest was checked in. Set once; a later correction does not
    -- move it.
    "checked_in_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checked_in_by_user_id" UUID,
    -- Who last corrected the details, if anyone did.
    "updated_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "guest_check_in_pkey" PRIMARY KEY ("booking_id")
);

-- The same rules the API applies, held by the table for any other writer.
ALTER TABLE "guest_check_in"
  ADD CONSTRAINT "guest_check_in_full_name_not_blank" CHECK (btrim("full_name") <> ''),
  ADD CONSTRAINT "guest_check_in_document_number_not_blank" CHECK (btrim("document_number") <> ''),
  ADD CONSTRAINT "guest_check_in_nationality_code" CHECK ("nationality" ~ '^[A-Z]{2}$'),
  ADD CONSTRAINT "guest_check_in_party_size" CHECK ("adults" BETWEEN 1 AND 20 AND "children" BETWEEN 0 AND 20),
  ADD CONSTRAINT "guest_check_in_phone_not_blank" CHECK ("phone" IS NULL OR btrim("phone") <> ''),
  ADD CONSTRAINT "guest_check_in_email_not_blank" CHECK ("email" IS NULL OR btrim("email") <> ''),
  ADD CONSTRAINT "guest_check_in_notes_not_blank" CHECK ("notes" IS NULL OR btrim("notes") <> '');

-- AddForeignKey
ALTER TABLE "guest_check_in" ADD CONSTRAINT "guest_check_in_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_check_in" ADD CONSTRAINT "guest_check_in_checked_in_by_user_id_fkey" FOREIGN KEY ("checked_in_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_check_in" ADD CONSTRAINT "guest_check_in_updated_by_user_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
