ALTER TABLE "product_images" ADD COLUMN IF NOT EXISTS "upload_key" UUID, ADD COLUMN IF NOT EXISTS "upload_hash" VARCHAR(64);
CREATE UNIQUE INDEX IF NOT EXISTS "product_images_product_id_upload_key_key" ON "product_images" ("product_id", "upload_key");
