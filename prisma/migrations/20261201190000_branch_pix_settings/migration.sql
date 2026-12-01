CREATE TYPE "PixKeyType" AS ENUM ('CPF', 'CNPJ', 'EMAIL', 'PHONE', 'RANDOM');

CREATE TABLE "branch_pix_settings" (
  "branch_id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "key_type" "PixKeyType" NOT NULL,
  "key" VARCHAR(77) NOT NULL,
  "receiver_name" VARCHAR(25) NOT NULL,
  "receiver_city" VARCHAR(15) NOT NULL,
  "revision" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "branch_pix_settings_pkey" PRIMARY KEY ("branch_id"),
  CONSTRAINT "branch_pix_settings_branch_id_tenant_id_fkey"
    FOREIGN KEY ("branch_id", "tenant_id") REFERENCES "branches"("id", "tenant_id") ON DELETE CASCADE,
  CONSTRAINT "branch_pix_settings_nonempty_check"
    CHECK (length(trim("key")) > 0 AND length(trim("receiver_name")) > 0 AND length(trim("receiver_city")) > 0)
);
CREATE UNIQUE INDEX "branch_pix_settings_branch_id_tenant_id_key" ON "branch_pix_settings"("branch_id", "tenant_id");
CREATE INDEX "branch_pix_settings_tenant_id_idx" ON "branch_pix_settings"("tenant_id");
ALTER TABLE "branch_pix_settings" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "branch_pix_settings" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "branch_pix_settings" FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE POLICY "branch_pix_settings_service_role_all"
      ON "branch_pix_settings" FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
END $$;
