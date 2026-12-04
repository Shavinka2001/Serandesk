-- The villa's own details: how it is reached, and its logo.
--
-- Additive only: three nullable columns and one new table. No existing row
-- changes.
--
-- The contact details are printed on the guest's bill. The logo is shown in
-- the workspace and on the bill, and is served from a random key so a new
-- logo is a new address (cached for good) and the address says nothing
-- about which business it belongs to.

ALTER TABLE "business" ADD COLUMN "address" TEXT;
ALTER TABLE "business" ADD COLUMN "contact_phone" TEXT;
ALTER TABLE "business" ADD COLUMN "contact_email" TEXT;

ALTER TABLE "business"
  ADD CONSTRAINT "business_address_length" CHECK ("address" IS NULL OR char_length("address") BETWEEN 1 AND 300);
ALTER TABLE "business"
  ADD CONSTRAINT "business_contact_phone_e164" CHECK ("contact_phone" IS NULL OR "contact_phone" ~ '^\+[1-9][0-9]{6,14}$');
ALTER TABLE "business"
  ADD CONSTRAINT "business_contact_email_shape" CHECK ("contact_email" IS NULL OR (char_length("contact_email") <= 254 AND "contact_email" ~ '^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$'));

-- One logo per business. The bytes live here rather than on "business" so
-- reading a business never loads an image.
CREATE TABLE "business_logo" (
    "business_id" UUID NOT NULL,
    -- 32 lowercase hex characters, new on every upload.
    "key" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "business_logo_pkey" PRIMARY KEY ("business_id"),
    CONSTRAINT "business_logo_key_shape" CHECK ("key" ~ '^[0-9a-f]{32}$'),
    -- No SVG: an SVG can carry script.
    CONSTRAINT "business_logo_content_type" CHECK ("content_type" IN ('image/png', 'image/jpeg', 'image/webp')),
    CONSTRAINT "business_logo_size" CHECK (octet_length("data") BETWEEN 1 AND 524288),
    CONSTRAINT "business_logo_dimensions" CHECK ("width" BETWEEN 16 AND 4096 AND "height" BETWEEN 16 AND 4096)
);

CREATE UNIQUE INDEX "business_logo_key_key" ON "business_logo"("key");

ALTER TABLE "business_logo" ADD CONSTRAINT "business_logo_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
