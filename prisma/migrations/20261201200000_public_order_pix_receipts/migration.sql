ALTER TABLE "orders" ADD COLUMN "pix_payload" TEXT, ADD COLUMN "pix_receiver_name" TEXT;

CREATE UNIQUE INDEX "stored_files_id_tenant_id_key" ON "stored_files"("id", "tenant_id");
CREATE TABLE "order_payment_receipts" (
  "order_id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "stored_file_id" UUID NOT NULL,
  "content_hash" VARCHAR(64) NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "order_payment_receipts_pkey" PRIMARY KEY ("order_id"),
  CONSTRAINT "order_payment_receipts_tenant_id_order_id_fkey"
    FOREIGN KEY ("tenant_id", "order_id") REFERENCES "orders"("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "order_payment_receipts_stored_file_id_tenant_id_fkey"
    FOREIGN KEY ("stored_file_id", "tenant_id") REFERENCES "stored_files"("id", "tenant_id") ON DELETE RESTRICT,
  CONSTRAINT "order_payment_receipts_hash_check" CHECK ("content_hash" ~ '^[a-f0-9]{64}$')
);
CREATE UNIQUE INDEX "order_payment_receipts_stored_file_id_key" ON "order_payment_receipts"("stored_file_id");
CREATE UNIQUE INDEX "order_payment_receipts_tenant_id_order_id_key" ON "order_payment_receipts"("tenant_id", "order_id");
CREATE UNIQUE INDEX "order_payment_receipts_stored_file_id_tenant_id_key" ON "order_payment_receipts"("stored_file_id", "tenant_id");
ALTER TABLE "order_payment_receipts" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "order_payment_receipts" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "order_payment_receipts" FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE POLICY "order_payment_receipts_service_role_all" ON "order_payment_receipts"
      FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
END $$;
