-- Guest check-out: the moment a checked-in guest left, and what they still
-- owed when they did.
--
-- Additive only: one new table. No existing row changes.
--
-- One row per stay, keyed by the stay itself, so a guest is checked out once.
-- The key is also a foreign key to the check-in, not only to the booking: a
-- guest who was never checked in cannot be checked out, and that is held by
-- the database for every writer, not only by the API. Undoing a check-out
-- deletes the row; the audit trail keeps that it happened.

-- CreateTable
CREATE TABLE "guest_check_out" (
    "booking_id" UUID NOT NULL,
    -- When the guest left. Set by the desk pressing the button, never typed.
    "checked_out_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checked_out_by_user_id" UUID,
    -- Rupee cents the guest still owed the villa when they left. Zero for a
    -- stay settled in full.
    "balance_due" INTEGER NOT NULL DEFAULT 0,
    -- How an unpaid balance will be settled, as the desk wrote it. Present
    -- exactly when something was left owing.
    "balance_note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "guest_check_out_pkey" PRIMARY KEY ("booking_id")
);

-- The same rules the API applies, held by the table for any other writer.
ALTER TABLE "guest_check_out"
  ADD CONSTRAINT "guest_check_out_balance_not_negative" CHECK ("balance_due" >= 0),
  ADD CONSTRAINT "guest_check_out_balance_note" CHECK (
    ("balance_due" = 0 AND "balance_note" IS NULL)
    OR (
      "balance_due" > 0
      AND "balance_note" IS NOT NULL
      AND btrim("balance_note") <> ''
      AND char_length("balance_note") <= 200
    )
  );

-- AddForeignKey: only a checked-in stay can be checked out.
ALTER TABLE "guest_check_out" ADD CONSTRAINT "guest_check_out_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "guest_check_in"("booking_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_check_out" ADD CONSTRAINT "guest_check_out_checked_out_by_user_id_fkey" FOREIGN KEY ("checked_out_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
