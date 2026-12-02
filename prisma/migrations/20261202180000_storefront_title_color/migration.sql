ALTER TABLE "storefronts" ADD COLUMN "title_color" VARCHAR(7) NOT NULL DEFAULT '#000000';
ALTER TABLE "storefronts" ADD CONSTRAINT "storefront_title_color_hex" CHECK ("title_color" ~ '^#[0-9A-Fa-f]{6}$');
