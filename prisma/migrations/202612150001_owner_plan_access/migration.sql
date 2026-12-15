CREATE TYPE "OwnerPlanAccess" AS ENUM ('NORMAL', 'GRANT_PENDING', 'SPECIAL', 'REVOKE_PENDING', 'REVOKED');

ALTER TABLE "tenants"
  ADD COLUMN "owner_plan_access" "OwnerPlanAccess" NOT NULL DEFAULT 'NORMAL',
  ADD COLUMN "owner_plan_access_version" INTEGER NOT NULL DEFAULT 0;

-- Serialize new checkout claims with owner changes on the same company.
CREATE FUNCTION nextstock_require_normal_checkout_access() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE access_state "OwnerPlanAccess";
BEGIN
  IF NEW.state IN ('CLAIMED', 'PROCESSING') THEN
    SELECT owner_plan_access INTO access_state FROM tenants
      WHERE id = NEW.tenant_id FOR UPDATE;
    IF access_state <> 'NORMAL' THEN
      RAISE EXCEPTION 'Checkout indisponível para acesso administrado.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER billing_checkout_requires_normal_access
BEFORE INSERT OR UPDATE OF state ON billing_checkout_intents
FOR EACH ROW EXECUTE FUNCTION nextstock_require_normal_checkout_access();
