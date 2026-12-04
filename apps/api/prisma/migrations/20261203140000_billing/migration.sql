-- Billing: the villa's menu, the dollar rate, and one bill per stay.
--
-- Additive only: new types, new tables and one new value on message_kind.
-- No existing row changes.
--
-- Money is integer minor units (cents) everywhere. A room charge may be in
-- US dollars - what Booking.com quotes - and is turned into rupees at the
-- villa's rate, which the bill keeps from the moment it is finalised so the
-- figure never moves afterwards. Rates are integer ten-thousandths of a
-- rupee per dollar: 298.5000 is stored as 2985000.

CREATE TYPE "menu_section" AS ENUM ('FREE_BREAKFAST', 'PAID');
CREATE TYPE "payment_collector" AS ENUM ('VILLA', 'CHANNEL');
CREATE TYPE "payment_method" AS ENUM ('CASH', 'CARD', 'BANK_TRANSFER', 'OTHER');
CREATE TYPE "bill_status" AS ENUM ('OPEN', 'FINAL');

-- The bill is a message the desk can send.
ALTER TYPE "message_kind" ADD VALUE IF NOT EXISTS 'BILL';

-- One foreign currency's rate for one business. The market rate is fetched
-- by the API; the house rate is the owner's own and wins while it is set.
CREATE TABLE "exchange_rate" (
    "business_id" UUID NOT NULL,
    "currency" TEXT NOT NULL,
    "market_rate" INTEGER,
    "market_as_of" TIMESTAMP(3),
    "market_attempted_at" TIMESTAMP(3),
    "house_rate" INTEGER,
    "house_set_at" TIMESTAMP(3),
    "house_set_by_user_id" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "exchange_rate_pkey" PRIMARY KEY ("business_id", "currency"),
    CONSTRAINT "exchange_rate_currency_code" CHECK ("currency" ~ '^[A-Z]{3}$' AND "currency" <> 'LKR'),
    CONSTRAINT "exchange_rate_positive" CHECK (("market_rate" IS NULL OR "market_rate" > 0) AND ("house_rate" IS NULL OR "house_rate" > 0))
);

-- A dish or service on the villa's menu. Free breakfast is listed for the
-- guests and never charged; the paid menu is what goes on a bill.
CREATE TABLE "menu_item" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "section" "menu_section" NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "price" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "menu_item_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "menu_item_name_length" CHECK (btrim("name") <> '' AND char_length("name") <= 80),
    CONSTRAINT "menu_item_description_length" CHECK ("description" IS NULL OR (btrim("description") <> '' AND char_length("description") <= 200)),
    CONSTRAINT "menu_item_price_by_section" CHECK (("section" = 'FREE_BREAKFAST' AND "price" = 0) OR ("section" = 'PAID' AND "price" > 0))
);
CREATE INDEX "menu_item_business_id_section_idx" ON "menu_item"("business_id", "section");

-- One bill per stay.
CREATE TABLE "bill" (
    "booking_id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    -- The room charge for the whole stay, in minor units of room_currency.
    -- Null until somebody enters it.
    "room_amount" INTEGER,
    "room_currency" TEXT NOT NULL DEFAULT 'LKR',
    -- Who takes the room charge: the villa, or the channel that sold it.
    "collected_by" "payment_collector" NOT NULL DEFAULT 'VILLA',
    "status" "bill_status" NOT NULL DEFAULT 'OPEN',
    -- Given at the first finalisation and kept for good, a reopened bill
    -- included.
    "invoice_number" TEXT,
    -- The dollar rate the bill was finalised at, kept through a reopening.
    "locked_rate" INTEGER,
    "finalized_at" TIMESTAMP(3),
    "finalized_by_user_id" UUID,
    -- The secret in the guest's link to their bill.
    "public_token" TEXT NOT NULL DEFAULT (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bill_pkey" PRIMARY KEY ("booking_id"),
    CONSTRAINT "bill_room_amount_range" CHECK ("room_amount" IS NULL OR ("room_amount" >= 0 AND "room_amount" <= 1000000000)),
    CONSTRAINT "bill_room_currency" CHECK ("room_currency" IN ('LKR', 'USD')),
    CONSTRAINT "bill_final_is_numbered" CHECK ("status" <> 'FINAL' OR ("invoice_number" IS NOT NULL AND "finalized_at" IS NOT NULL)),
    CONSTRAINT "bill_locked_rate_positive" CHECK ("locked_rate" IS NULL OR "locked_rate" > 0)
);
CREATE UNIQUE INDEX "bill_public_token_key" ON "bill"("public_token");
CREATE UNIQUE INDEX "bill_business_invoice_number_key" ON "bill"("business_id", "invoice_number");

-- An extra on a bill: a dish from the paid menu, or anything typed by hand.
-- The price is copied in, so a later price change does not move old bills.
CREATE TABLE "bill_line" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "menu_item_id" UUID,
    "description" TEXT NOT NULL,
    "unit_price" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    -- The client's id for this one submission, so a double press adds once.
    "request_key" TEXT NOT NULL,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bill_line_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bill_line_description_length" CHECK (btrim("description") <> '' AND char_length("description") <= 80),
    CONSTRAINT "bill_line_price_range" CHECK ("unit_price" > 0 AND "unit_price" <= 100000000),
    CONSTRAINT "bill_line_quantity_range" CHECK ("quantity" BETWEEN 1 AND 99)
);
CREATE UNIQUE INDEX "bill_line_one_per_request_key" ON "bill_line"("booking_id", "request_key");

-- Money the villa received against a bill, in rupees.
CREATE TABLE "payment" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "amount" INTEGER NOT NULL,
    "method" "payment_method" NOT NULL,
    "note" TEXT,
    "request_key" TEXT NOT NULL,
    "received_by_user_id" UUID,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payment_amount_range" CHECK ("amount" > 0 AND "amount" <= 1000000000),
    CONSTRAINT "payment_note_length" CHECK ("note" IS NULL OR (btrim("note") <> '' AND char_length("note") <= 120))
);
CREATE UNIQUE INDEX "payment_one_per_request_key" ON "payment"("booking_id", "request_key");

-- The last invoice number given, per business and year: INV-2026-0001.
CREATE TABLE "invoice_sequence" (
    "business_id" UUID NOT NULL,
    "year" INTEGER NOT NULL,
    "last_number" INTEGER NOT NULL,

    CONSTRAINT "invoice_sequence_pkey" PRIMARY KEY ("business_id", "year")
);

-- AddForeignKey
ALTER TABLE "exchange_rate" ADD CONSTRAINT "exchange_rate_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "exchange_rate" ADD CONSTRAINT "exchange_rate_house_set_by_user_id_fkey" FOREIGN KEY ("house_set_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "menu_item" ADD CONSTRAINT "menu_item_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "bill" ADD CONSTRAINT "bill_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "bill" ADD CONSTRAINT "bill_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "bill" ADD CONSTRAINT "bill_finalized_by_user_id_fkey" FOREIGN KEY ("finalized_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "bill_line" ADD CONSTRAINT "bill_line_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bill"("booking_id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "bill_line" ADD CONSTRAINT "bill_line_menu_item_id_fkey" FOREIGN KEY ("menu_item_id") REFERENCES "menu_item"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "bill_line" ADD CONSTRAINT "bill_line_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "payment" ADD CONSTRAINT "payment_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bill"("booking_id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "payment" ADD CONSTRAINT "payment_received_by_user_id_fkey" FOREIGN KEY ("received_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "invoice_sequence" ADD CONSTRAINT "invoice_sequence_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
