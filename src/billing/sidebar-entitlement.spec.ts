import { BillingController } from './billing.controller';
describe('sidebar effective billing policy', () => {
  const financial = {
    allowed: false,
    reason: 'TRIAL_EXPIRED',
    redirectTo: '/perfil.html',
  };
  async function response(allowed: boolean, reason: string) {
    const subscription = { status: 'trialing' };
    const snapshots = {
      getForTenant: jest.fn().mockResolvedValue({
        subscription,
        entitlement: financial,
        enforcementEnabled: true,
      }),
    };
    const context = {
      resolve: jest.fn().mockResolvedValue({
        tenantId: 'resolved-tenant',
        branchId: 'resolved-branch',
      }),
    };
    const access = {
      forUser: jest
        .fn()
        .mockResolvedValue({ allowed, reason, redirectTo: '/perfil.html' }),
    };
    const controller = new BillingController(
      {} as any,
      snapshots as any,
      {} as any,
      {} as any,
      {} as any,
      context as any,
      {} as any,
      access as any,
    );
    const result = await controller.subscription(
      { user: { id: 'user', tenantId: 'untrusted-default' } } as any,
      'requested-branch',
    );
    return { result, access, subscription };
  }
  it('unlocks navigation for authorized test access without inventing a paid subscription', async () => {
    const { result, access, subscription } = await response(
      true,
      'PRODUCT_DIAGNOSTIC_ACCESS',
    );
    expect(result.entitlement.allowed).toBe(true);
    expect(result.financialEntitlement).toEqual(financial);
    expect(result.subscription).toBe(subscription);
    expect(access.forUser).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user', tenantId: 'resolved-tenant' }),
      expect.any(Date),
      'resolved-branch',
    );
  });
  it('keeps denied users restricted to the billing/profile flow', async () => {
    const { result } = await response(false, 'TRIAL_EXPIRED');
    expect(result.entitlement.allowed).toBe(false);
  });
  it('preserves normal paid access', async () => {
    const { result } = await response(true, 'SUBSCRIPTION_ACTIVE');
    expect(result.entitlement.reason).toBe('SUBSCRIPTION_ACTIVE');
  });
});
