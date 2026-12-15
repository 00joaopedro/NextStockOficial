import {
  measureProductStage,
  productTrace,
  productDiagnosticAllowed,
} from './product-diagnostic';
import { BillingEntitlementService } from '../billing/billing-entitlement.service';
describe('product diagnostics isolation', () => {
  const original = { ...process.env };
  afterEach(() => {
    process.env = { ...original };
  });
  it('defaults off and requires both account and tenant', () => {
    const u = { email: '0oficialbills@gmail.com', tenantId: 'a' };
    delete process.env.PRODUCT_DIAGNOSTICS_ENABLED;
    expect(productDiagnosticAllowed(u)).toBe(false);
    process.env.PRODUCT_DIAGNOSTICS_ENABLED = 'true';
    process.env.PRODUCT_DIAGNOSTIC_TENANT_ID = 'a';
    expect(productDiagnosticAllowed(u)).toBe(true);
    expect(productDiagnosticAllowed({ ...u, tenantId: 'b' })).toBe(false);
    expect(
      productDiagnosticAllowed({ ...u, email: 'other@example.test' }),
    ).toBe(false);
  });
  it('keeps concurrent request measurements separate, including failures', async () => {
    const a = { started: 0, stages: {} },
      b = { started: 0, stages: {} };
    await Promise.all([
      productTrace.run(a, () =>
        measureProductStage('write', () => Promise.resolve(3)),
      ),
      productTrace.run(b, () =>
        measureProductStage('context', () =>
          Promise.reject(new Error('private')),
        ).catch(() => null),
      ),
    ]);
    expect(Object.keys(a.stages)).toEqual(['write']);
    expect(Object.keys(b.stages)).toEqual(['context']);
    expect(JSON.stringify(b)).not.toContain('private');
  });
  it('ignores background work and stages finishing after the response', async () => {
    const trace = { started: 0, stages: {}, finished: false };
    await productTrace.run(trace, async () => {
      await productTrace.exit(() =>
        measureProductStage('background', () => Promise.resolve()),
      );
      await measureProductStage('late', () => {
        trace.finished = true;
        return Promise.resolve();
      });
    });
    expect(trace.stages).toEqual({});
  });
  it('requires stored email and a live admin membership for billing exemption', async () => {
    process.env.PRODUCT_DIAGNOSTICS_ENABLED = 'true';
    process.env.PRODUCT_DIAGNOSTIC_TENANT_ID = 'a';
    process.env.BILLING_ENFORCEMENT_ENABLED = 'true';
    const db: any = {
      userProfile: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ email: '0oficialbills@gmail.com' }),
      },
      tenantMember: {
        findFirst: jest.fn().mockResolvedValue({ id: 'member' }),
      },
      tenant: {
        findUnique: jest.fn().mockResolvedValue({ ownerPlanAccess: 'NORMAL' }),
      },
      subscription: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const service = new BillingEntitlementService(db);
    const u: any = { id: 'user', tenantId: 'a', role: 'Admin' };
    expect((await service.forUser(u, new Date(), 'branch')).reason).toBe(
      'PRODUCT_DIAGNOSTIC_ACCESS',
    );
    expect(db.tenantMember.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId: 'a',
          branchId: 'branch',
          role: 'Admin',
        }),
      }),
    );
    expect((await service.forUser({ ...u, tenantId: 'b' })).allowed).toBe(
      false,
    );
    db.tenantMember.findFirst.mockResolvedValue(null);
    expect((await service.forUser(u)).allowed).toBe(false);
    expect(db.tenantMember.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userProfile: { email: '0oficialbills@gmail.com' },
        }),
      }),
    );
    db.userProfile.findUnique.mockResolvedValue({
      email: 'other@example.test',
    });
    expect((await service.forUser(u)).allowed).toBe(false);
  });
});
