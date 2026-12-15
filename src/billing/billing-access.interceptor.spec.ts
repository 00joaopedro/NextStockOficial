import { ForbiddenException } from '@nestjs/common';
import { BillingEntitlementService } from './billing-entitlement.service';
import { of } from 'rxjs';
import { BillingAccessInterceptor } from './billing-access.interceptor';

describe('BillingAccessInterceptor', () => {
  beforeEach(() => {
    process.env.BILLING_ENFORCEMENT_ENABLED = 'true';
  });

  function context(user: any, request: object = {}) {
    return {
      getHandler: () => function handler() {},
      getClass: () => class Controller {},
      switchToHttp: () => ({ getRequest: () => ({ user, ...request }) }),
    } as any;
  }

  it('retorna 402 estruturado quando entitlement bloqueia', async () => {
    const interceptor = new BillingAccessInterceptor(
      { getAllAndOverride: () => false } as any,
      {
        forUser: jest.fn().mockResolvedValue({
          allowed: false,
          reason: 'TRIAL_EXPIRED',
          redirectTo: '/perfil.html',
        }),
      } as any,
      {} as never,
    );
    await expect(
      interceptor.intercept(context({ tenantId: 'tenant' }), {
        handle: () => of(true),
      }),
    ).rejects.toMatchObject({ status: 402 });
  });

  it('BillingExempt ignora enforcement', async () => {
    const entitlement = { forUser: jest.fn() };
    const interceptor = new BillingAccessInterceptor(
      { getAllAndOverride: () => true } as any,
      entitlement as any,
      {} as never,
    );
    const stream = await interceptor.intercept(
      context({ tenantId: 'tenant' }),
      {
        handle: () => of('ok'),
      },
    );
    expect(entitlement.forUser).not.toHaveBeenCalled();
    expect(stream).toBeDefined();
  });
  it.each([true, false])(
    'uses the authorized branch tenant with or without a prior guard (%s)',
    async (guarded) => {
      const ownerAccess = jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve({
          ownerPlanAccess: where.id === 'revoked' ? 'REVOKED' : 'SPECIAL',
        }),
      );
      const entitlement = new BillingEntitlementService({
        tenant: { findUnique: ownerAccess },
      } as never);
      const resolve = jest
        .fn()
        .mockResolvedValue({ tenantId: 'revoked', branchId: 'branch-b' });
      const interceptor = new BillingAccessInterceptor(
        { getAllAndOverride: () => false } as never,
        entitlement,
        { resolve } as never,
      );
      const allowed = {
        id: 'member',
        tenantId: 'allowed',
        branchId: 'branch-a',
      };
      const denied = { ...allowed, tenantId: 'revoked', branchId: 'branch-b' };
      const next = { handle: jest.fn(() => of('ok')) };
      await expect(
        interceptor.intercept(
          context(allowed, {
            headers: { 'x-nextstock-branch-id': 'branch-b' },
            ...(guarded
              ? { tenantContext: { tenantId: 'revoked', branchId: 'branch-b' } }
              : {}),
          }),
          next,
        ),
      ).rejects.toMatchObject({
        status: 402,
        response: { reason: 'OWNER_ACCESS_REVOKED' },
      });
      expect(next.handle).not.toHaveBeenCalled();
      expect(resolve).toHaveBeenCalledTimes(guarded ? 0 : 1);
      resolve.mockResolvedValue({ tenantId: 'allowed', branchId: 'branch-a' });
      await interceptor.intercept(
        context(denied, {
          headers: { 'x-nextstock-branch-id': 'branch-a' },
          ...(guarded
            ? { tenantContext: { tenantId: 'allowed', branchId: 'branch-a' } }
            : {}),
        }),
        next,
      );
      expect(next.handle).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects a branch without membership before looking up billing access', async () => {
    const entitlement = { forUser: jest.fn() };
    const interceptor = new BillingAccessInterceptor(
      { getAllAndOverride: () => false } as never,
      entitlement as never,
      {
        resolve: jest.fn().mockRejectedValue(new ForbiddenException()),
      } as never,
    );
    await expect(
      interceptor.intercept(
        context(
          { tenantId: 'allowed', branchId: 'branch-a' },
          {
            headers: { 'x-nextstock-branch-id': 'foreign-branch' },
          },
        ),
        { handle: () => of('ok') },
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(entitlement.forUser).not.toHaveBeenCalled();
  });
});
