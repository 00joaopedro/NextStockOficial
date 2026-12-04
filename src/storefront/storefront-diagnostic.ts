import { Prisma } from '@prisma/client';
import { storefrontRuntime } from '../config/storefront-runtime';
import { BillingEntitlementService } from '../billing/billing-entitlement.service';
import type { PrismaService } from '../prisma/prisma.service';
import { storefrontAvailability } from './storefront-availability';
import { normalizePublicSlug } from './storefront-slug';
import { publicStorefrontUrl } from './storefront-url';

// Call only inside a READ ONLY transaction. Output deliberately omits IDs,
// personal data, prices, Pix keys, database URLs and subscription identifiers.
export async function storefrontDiagnostic(
  tx: Prisma.TransactionClient,
  input: string,
) {
  const slug = normalizePublicSlug(input);
  const include = {
    tenant: { select: { mode: true } },
    branch: { select: { isActive: true } },
  };
  let store = await tx.storefront.findUnique({
    where: { publicSlug: slug },
    include,
  });
  let resolvedByAlias = false;
  if (!store) {
    const alias = await tx.storefrontSlugRedirect.findUnique({
      where: { oldSlug: slug },
      include: { storefront: { include } },
    });
    if (alias && (!alias.expiresAt || alias.expiresAt > new Date())) {
      store = alias.storefront;
      resolvedByAlias = true;
    }
  }
  const billing = new BillingEntitlementService(tx as unknown as PrismaService);
  const financial = store ? await billing.forTenant(store.tenantId) : null;
  const access = store ? await billing.forTenantAccess(store.tenantId) : null;
  const scope = store
    ? { tenantId: store.tenantId, branchId: store.branchId }
    : null;
  const productCount = scope ? await tx.product.count({ where: scope }) : 0;
  const publicProductCount =
    store && scope
      ? await tx.storefrontProduct.count({
          where: { storefrontId: store.id, product: scope },
        })
      : 0;
  const runtime = storefrontRuntime();
  const availability = storefrontAvailability(store, access);
  return {
    found: !!store,
    resolvedByAlias,
    status: store?.status ?? null,
    branchActive: store?.branch.isActive ?? null,
    mode: store?.tenant.mode ?? null,
    publicUrl: store ? publicStorefrontUrl(store.publicSlug) : null,
    billingEnforced:
      process.env.BILLING_ENFORCEMENT_ENABLED?.toLowerCase() === 'true',
    ...runtime,
    orderingReady:
      availability.available &&
      runtime.orderingEnabled &&
      runtime.tokenSecretConfigured &&
      store?.orderingEnabled === true,
    financialReason: financial?.reason ?? null,
    accessReason: access?.reason ?? null,
    availability,
    productCount,
    publicProductCount,
    catalogComplete: productCount === publicProductCount,
  };
}
