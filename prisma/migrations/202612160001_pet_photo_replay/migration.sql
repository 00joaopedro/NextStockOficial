ALTER TABLE "pet_photos" ADD COLUMN "upload_key" TEXT, ADD COLUMN "upload_hash" TEXT;
CREATE UNIQUE INDEX "pet_photos_pet_id_upload_key_key" ON "pet_photos"("pet_id", "upload_key");
