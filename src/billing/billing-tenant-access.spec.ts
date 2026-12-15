import { SubscriptionStatus } from '@prisma/client';
import { BillingEntitlementService } from './billing-entitlement.service';

describe('Tenant access versus financial subscription state', () => {
  const previous = process.env.BILLING_ENFORCEMENT_ENABLED;
  afterEach(() => {
    if (previous === undefined) delete process.env.BILLING_ENFORCEMENT_ENABLED;
    else process.env.BILLING_ENFORCEMENT_ENABLED = previous;
  });
  it.each([
    SubscriptionStatus.expired,
    SubscriptionStatus.past_due,
    SubscriptionStatus.trialing,
  ])(
    'permits rollout access for an existing %s subscription without rewriting its financial state',
    async (status) => {
      process.env.BILLING_ENFORCEMENT_ENABLED = 'false';
      const subscription = {
        id: 'subscription',
        status,
        trialEndsAt: new Date(0),
      };
      const prisma = {
        tenant: { findUnique: jest.fn().mockResolvedValue({ ownerPlanAccess: 'NORMAL' }) },
        subscription: { findFirst: jest.fn().mockResolvedValue(subscription) },
      };
      const service = new BillingEntitlementService(prisma as never);
      expect(await service.forTenantAccess('tenant-a')).toMatchObject({
        allowed: true,
        reason: 'ROLLOUT_ENFORCEMENT_DISABLED',
        subscription,
      });
      expect((await service.forTenant('tenant-a')).allowed).toBe(false);
      expect(prisma.subscription.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { tenantId: 'tenant-a' } }),
      );
      process.env.BILLING_ENFORCEMENT_ENABLED = 'true';
      expect((await service.forTenantAccess('tenant-a')).allowed).toBe(false);
    },
  );
  it('uses the same tenant access policy for ordinary authenticated users', async () => {
    process.env.BILLING_ENFORCEMENT_ENABLED = 'false';
    const service = new BillingEntitlementService({
      tenant: { findUnique: jest.fn().mockResolvedValue({ ownerPlanAccess: 'NORMAL' }) },
      subscription: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ status: SubscriptionStatus.expired }),
      },
    } as never);
    expect(
      await service.forUser({
        id: 'ordinary-user',
        tenantId: 'tenant-a',
      } as never),
    ).toMatchObject({ allowed: true, reason: 'ROLLOUT_ENFORCEMENT_DISABLED' });
  });
});
