import {
  StorefrontStatus,
  SubscriptionStatus,
  SystemMode,
} from '@prisma/client';
import { storefrontDiagnostic } from './storefront-diagnostic';

describe('Read-only storefront report', () => {
  const previous = { ...process.env };
  afterEach(() => {
    process.env = { ...previous };
  });
  it('distinguishes a billing denial from a missing catalog, without printing sensitive records', async () => {
    process.env.BILLING_ENFORCEMENT_ENABLED = 'false';
    process.env.STOREFRONT_PUBLIC_READ_ENABLED = 'true';
    process.env.PUBLIC_APP_URL = 'https://nextstocks.online';
    const store = {
      publicSlug: 'maximus-4',
      id: 'private-store-id',
      tenantId: 'private-tenant-id',
      branchId: 'private-branch-id',
      status: StorefrontStatus.active,
      branch: { isActive: true },
      tenant: { mode: SystemMode.padrao },
    };
    const tx = {
      storefront: { findUnique: jest.fn().mockResolvedValue(store) },
      tenant: { findUnique: jest.fn().mockResolvedValue({ ownerPlanAccess: 'NORMAL' }) },
      subscription: {
        findFirst: jest
          .fn()
          .mockResolvedValue({
            id: 'private-subscription-id',
            status: SubscriptionStatus.expired,
          }),
      },
      product: { count: jest.fn().mockResolvedValue(14) },
      storefrontProduct: { count: jest.fn().mockResolvedValue(0) },
    };
    const result = await storefrontDiagnostic(tx as never, 'Maximus 4');
    expect(result).toMatchObject({
      found: true,
      financialReason: 'SUBSCRIPTION_EXPIRED',
      accessReason: 'ROLLOUT_ENFORCEMENT_DISABLED',
      availability: { available: true },
      productCount: 14,
      publicProductCount: 0,
      catalogComplete: false,
      publicUrl: 'https://www.nextstocks.online/loja/maximus-4',
    });
    expect(JSON.stringify(result)).not.toMatch(
      /private-|tenantId|branchId|password|pix/,
    );
    expect(tx.storefrontProduct.count).toHaveBeenCalledWith({
      where: {
        storefrontId: store.id,
        product: { tenantId: store.tenantId, branchId: store.branchId },
      },
    });
    process.env.BILLING_ENFORCEMENT_ENABLED = 'true';
    expect(
      (await storefrontDiagnostic(tx as never, 'maximus-4')).availability,
    ).toMatchObject({ available: false, code: 'SUBSCRIPTION_EXPIRED' });
  });
  it('does not query subscriptions or catalog for an unknown public slug', async () => {
    const tx = {
      storefront: { findUnique: jest.fn().mockResolvedValue(null) },
      storefrontSlugRedirect: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    expect(await storefrontDiagnostic(tx as never, 'missing')).toMatchObject({
      found: false,
      availability: { available: false, code: 'NOT_FOUND' },
    });
  });
});
