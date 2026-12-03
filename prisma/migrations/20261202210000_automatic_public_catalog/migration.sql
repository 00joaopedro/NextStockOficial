-- All current and future branch products have a public catalog entry.
CREATE FUNCTION sync_storefront_catalog() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'products' THEN
    INSERT INTO storefront_products (id, storefront_id, product_id, public_slug, is_published, available_for_online_order, updated_at)
    SELECT gen_random_uuid(), s.id, NEW.id, 'produto-' || NEW.id::text, true, true, CURRENT_TIMESTAMP
    FROM storefronts s WHERE s.tenant_id = NEW.tenant_id AND s.branch_id = NEW.branch_id
    ON CONFLICT (storefront_id, product_id) DO UPDATE SET is_published=true, available_for_online_order=true, public_name=NULL, public_description=NULL, updated_at=CURRENT_TIMESTAMP;
  ELSE
    INSERT INTO storefront_products (id, storefront_id, product_id, public_slug, is_published, available_for_online_order, updated_at)
    SELECT gen_random_uuid(), NEW.id, p.id, 'produto-' || p.id::text, true, true, CURRENT_TIMESTAMP
    FROM products p WHERE p.tenant_id = NEW.tenant_id AND p.branch_id = NEW.branch_id
    ON CONFLICT (storefront_id, product_id) DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER products_public_catalog AFTER INSERT OR UPDATE ON products FOR EACH ROW EXECUTE FUNCTION sync_storefront_catalog();
CREATE TRIGGER storefront_public_catalog AFTER INSERT ON storefronts FOR EACH ROW EXECUTE FUNCTION sync_storefront_catalog();
INSERT INTO storefront_products (id, storefront_id, product_id, public_slug, is_published, available_for_online_order, updated_at)
SELECT gen_random_uuid(), s.id, p.id, 'produto-' || p.id::text, true, true, CURRENT_TIMESTAMP
FROM products p JOIN storefronts s ON s.tenant_id=p.tenant_id AND s.branch_id=p.branch_id
ON CONFLICT (storefront_id, product_id) DO UPDATE SET is_published=true, available_for_online_order=true, public_name=NULL, public_description=NULL, updated_at=CURRENT_TIMESTAMP;
