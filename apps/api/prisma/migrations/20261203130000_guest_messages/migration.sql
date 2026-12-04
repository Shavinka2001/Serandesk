-- Guest messages over WhatsApp, sent by click-to-chat.
--
-- Additive only: one nullable column, one new type and two new tables. No
-- existing row changes.
--
-- SeranDesk does not send anything itself. The desk presses a button, the
-- villa's own WhatsApp opens with the message written out, and staff press
-- Send there. What is stored is the villa's wording for each kind of
-- message, and a note of which message was opened for which stay, so the
-- desk can see that a guest has already been welcomed.

-- The guest's number, in international form (E.164: "+94771234567"), so a
-- WhatsApp link can be built from it without guessing a country.
ALTER TABLE "booking" ADD COLUMN "guest_phone" TEXT;
ALTER TABLE "booking"
  ADD CONSTRAINT "booking_guest_phone_e164" CHECK ("guest_phone" IS NULL OR "guest_phone" ~ '^\+[1-9][0-9]{6,14}$');

-- CreateEnum
CREATE TYPE "message_kind" AS ENUM ('BOOKING_CONFIRMATION', 'PRE_ARRIVAL', 'WELCOME', 'THANK_YOU');

-- The villa's own wording for one kind of message. A kind with no row uses
-- the standard wording the API carries.
CREATE TABLE "message_template" (
    "business_id" UUID NOT NULL,
    "kind" "message_kind" NOT NULL,
    "body" TEXT NOT NULL,
    "updated_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "message_template_pkey" PRIMARY KEY ("business_id", "kind"),
    CONSTRAINT "message_template_body_length" CHECK (btrim("body") <> '' AND char_length("body") <= 1000)
);

-- One message opened in WhatsApp for one stay. Not proof of delivery: the
-- person pressed the button, and WhatsApp is where it was sent from.
CREATE TABLE "guest_message" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "kind" "message_kind" NOT NULL,
    "sent_by_user_id" UUID,
    "sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "guest_message_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "guest_message_booking_id_sent_at_idx" ON "guest_message"("booking_id", "sent_at");

-- AddForeignKey
ALTER TABLE "message_template" ADD CONSTRAINT "message_template_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "message_template" ADD CONSTRAINT "message_template_updated_by_user_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "guest_message" ADD CONSTRAINT "guest_message_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "guest_message" ADD CONSTRAINT "guest_message_sent_by_user_id_fkey" FOREIGN KEY ("sent_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
