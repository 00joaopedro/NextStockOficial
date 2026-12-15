import {
  OwnerPlanAccess,
  PrismaClient,
  Role,
  SystemType,
} from '@prisma/client';
import { BillingEntitlementService } from '../../src/billing/billing-entitlement.service';
import { BillingEventsService } from '../../src/billing/billing-events.service';
import { randomUUID } from 'node:crypto';
import { OwnerPlanAccessService } from '../../src/billing/owner-plan-access.service';
import { SubscriptionsService } from '../../src/billing/subscriptions.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import {
  createBranch,
  createMembership,
  createProfile,
  createTenant,
} from '../factories/security.factory';
import {
  assertSafeTestDatabaseUrl,
  hasSecurityTestDatabase,
} from '../helpers/test-database.guard';

const suite = hasSecurityTestDatabase() ? describe : describe.skip;
suite('owner plan access in PostgreSQL', () => {
  const client = hasSecurityTestDatabase()
    ? new PrismaClient({
        datasourceUrl: assertSafeTestDatabaseUrl(
          process.env.SECURITY_TEST_DATABASE_URL,
        ),
      })
    : null;
  const db = client as unknown as PrismaService;
  const entitlement = new BillingEntitlementService(db);
  const events = new BillingEventsService(db);
  const subscriptions = new SubscriptionsService(db, entitlement, events);
  const service = new OwnerPlanAccessService(db, events, subscriptions);
  afterAll(async () => client?.$disconnect());

  async function setup(type: SystemType) {
    const tenant = await createTenant(db, { systemType: type });
    const branch = await createBranch(db, tenant);
    const profile = await createProfile(db, {
      tenantId: tenant.id,
      role: Role.Admin,
    });
    await createMembership(db, profile, tenant, branch, Role.Admin);
    const actor = await createProfile(db, { role: Role.superAdmin });
    return { tenant, branch, profile, actor };
  }

  it.each([SystemType.padrao, SystemType.petshop])(
    'grants and revokes access while preserving %s and financial history',
    async (type) => {
      const { tenant, profile, actor } = await setup(type);
      const unrelated = await createTenant(db);
      const target = await service.lookup(`  ${profile.email.toUpperCase()}  `);
      await expect(
        service.change(actor.id, {
          ...target,
          tenantId: unrelated.id,
          action: 'grant',
        }),
      ).rejects.toThrow('vínculo mudou');
      await expect(
        service.change(actor.id, { ...target, action: 'grant' }),
      ).resolves.toMatchObject({ access: 'SPECIAL' });
      await service.change(actor.id, { ...target, action: 'grant' });
      expect(await entitlement.forTenantAccess(tenant.id)).toMatchObject({
        allowed: true,
        reason: 'SPECIAL_PLAN',
      });
      expect(
        await db.tenant.findUnique({ where: { id: tenant.id } }),
      ).toMatchObject({ systemType: type, mode: tenant.mode });
      const revoke = await service.lookup(profile.email);
      await service.change(actor.id, { ...revoke, action: 'revoke' });
      // Even a later payment that marks the financial subscription active cannot restore access.
      await db.subscription.create({
        data: { tenantId: tenant.id, status: 'active' },
      });
      expect(await entitlement.forTenantAccess(tenant.id)).toMatchObject({
        allowed: false,
        reason: 'OWNER_ACCESS_REVOKED',
      });
      expect(await entitlement.forTenant(unrelated.id)).not.toMatchObject({
        reason: 'OWNER_ACCESS_REVOKED',
      });
      expect(
        await db.billingEvent.count({
          where: { tenantId: tenant.id, source: 'owner_plan_access' },
        }),
      ).toBe(4);
    },
  );

  it('keeps pending cancellation visible and retries without restoring access', async () => {
    const { tenant, profile, actor } = await setup(SystemType.padrao);
    await db.subscription.create({
      data: { tenantId: tenant.id, status: 'active' },
    });
    const cancel = jest
      .spyOn(subscriptions, 'cancelForTenant')
      .mockRejectedValueOnce(new Error('provider unavailable'));
    try {
      await expect(
        service.change(actor.id, {
          ...(await service.lookup(profile.email)),
          action: 'revoke',
        }),
      ).resolves.toMatchObject({
        pending: true,
        access: OwnerPlanAccess.REVOKE_PENDING,
      });
      expect((await entitlement.forTenantAccess(tenant.id)).allowed).toBe(
        false,
      );
      await expect(
        service.change(actor.id, {
          ...(await service.lookup(profile.email)),
          action: 'revoke',
        }),
      ).resolves.toMatchObject({
        pending: false,
        access: OwnerPlanAccess.REVOKED,
      });
      expect(cancel).toHaveBeenCalledTimes(2);
    } finally {
      cancel.mockRestore();
    }
  });

  it('blocks owner changes while checkout is unresolved and blocks new claims after grant', async () => {
    const { tenant, profile, actor } = await setup(SystemType.padrao);
    const subscription = await db.subscription.create({
      data: { tenantId: tenant.id },
    });
    const plan = await db.plan.create({
      data: { name: 'Teste', slug: randomUUID(), priceCents: 100 },
    });
    const claim = () =>
      db.billingCheckoutIntent.create({
        data: {
          tenantId: tenant.id,
          subscriptionId: subscription.id,
          planId: plan.id,
          provider: 'MERCADO_PAGO',
          idempotencyKey: randomUUID(),
          payloadHash: 'test',
          externalReference: randomUUID(),
          claimToken: randomUUID(),
          leaseExpiresAt: new Date(Date.now() + 5000),
        },
      });
    const intent = await claim();
    await expect(
      service.change(actor.id, {
        ...(await service.lookup(profile.email)),
        action: 'grant',
      }),
    ).rejects.toThrow('checkout em processamento');
    await db.billingCheckoutIntent.update({
      where: { id: intent.id },
      data: { state: 'FAILED_FINAL' },
    });
    await service.change(actor.id, {
      ...(await service.lookup(profile.email)),
      action: 'grant',
    });
    await expect(claim()).rejects.toThrow('Checkout indisponível');
  });

  it('rejects unknown and ambiguous accounts', async () => {
    await expect(service.lookup('unknown@test.local')).rejects.toThrow(
      'não cadastrado',
    );
    const { profile } = await setup(SystemType.petshop);
    const other = await createTenant(db);
    await createMembership(
      db,
      profile,
      other,
      await createBranch(db, other),
      Role.Admin,
    );
    await expect(service.lookup(profile.email)).rejects.toThrow(
      'única empresa',
    );
  });
});
