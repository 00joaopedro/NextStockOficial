import { PrismaClient, Role } from '@prisma/client';
import * as request from 'supertest';
import {
  createTenant,
  createBranch,
  createProfile,
  createMembership,
} from '../factories/security.factory';
import { createSecurityHttpApp } from '../helpers/security-http-app';
import {
  assertSafeTestDatabaseUrl,
  hasSecurityTestDatabase,
} from '../helpers/test-database.guard';
const suite = hasSecurityTestDatabase() ? describe : describe.skip;
suite('sidebar uses the same scoped access policy as API requests', () => {
  const original = { ...process.env };
  const db = hasSecurityTestDatabase()
    ? new PrismaClient({
        datasourceUrl: assertSafeTestDatabaseUrl(
          process.env.SECURITY_TEST_DATABASE_URL,
        ),
      })
    : null;
  let fixture: Awaited<ReturnType<typeof createSecurityHttpApp>>;
  let target: { id: string; branchId: string },
    other: { id: string; branchId: string };
  beforeAll(async () => {
    fixture = await createSecurityHttpApp();
    const users: Array<{ id: string; branchId: string }> = [];
    for (const email of [
      '0oficialbills@gmail.com',
      'unpaid-sidebar@test.local',
    ]) {
      const tenant = await createTenant(db!);
      const branch = await createBranch(db!, tenant);
      const profile = await createProfile(db!, {
        tenantId: tenant.id,
        role: Role.Admin,
        email,
      });
      await createMembership(db!, profile, tenant, branch, Role.Admin);
      fixture.registerUser({
        id: profile.id,
        email: profile.email,
        role: Role.Admin,
        tenantId: tenant.id,
        branchId: branch.id,
      });
      users.push({ id: profile.id, branchId: branch.id });
      if (email.startsWith('0oficial'))
        process.env.PRODUCT_DIAGNOSTIC_TENANT_ID = tenant.id;
    }
    [target, other] = users;
    process.env.PRODUCT_DIAGNOSTICS_ENABLED = 'true';
    process.env.BILLING_ENFORCEMENT_ENABLED = 'true';
  });
  afterAll(async () => {
    await fixture?.app.close();
    await db?.$disconnect();
    process.env = { ...original };
  });
  const headers = (user: { id: string; branchId: string }) => ({
    'x-test-user-id': user.id,
    'x-nextstock-branch-id': user.branchId,
  });
  it('allows the configured account while retaining its unpaid financial state', async () => {
    const res = await request(fixture.app.getHttpServer())
      .get('/api/billing/subscription')
      .set(headers(target))
      .expect('Cache-Control', 'no-store')
      .expect(200);
    expect(res.body.entitlement).toMatchObject({
      allowed: true,
      reason: 'PRODUCT_DIAGNOSTIC_ACCESS',
    });
    expect(res.body.financialEntitlement.allowed).toBe(false);
    expect(res.body.subscription).toBeNull();
    await request(fixture.app.getHttpServer())
      .get('/api/products')
      .set(headers(target))
      .expect(200);
  });
  it('keeps other unpaid accounts blocked', async () => {
    const res = await request(fixture.app.getHttpServer())
      .get('/api/billing/subscription')
      .set(headers(other))
      .expect(200);
    expect(res.body.entitlement.allowed).toBe(false);
    await request(fixture.app.getHttpServer())
      .get('/api/products')
      .set(headers(other))
      .expect(402);
  });
  it('rejects a foreign branch and revokes the exception when disabled', async () => {
    await request(fixture.app.getHttpServer())
      .get('/api/billing/subscription')
      .set({ ...headers(target), 'x-nextstock-branch-id': other.branchId })
      .expect(403);
    process.env.PRODUCT_DIAGNOSTICS_ENABLED = 'false';
    const res = await request(fixture.app.getHttpServer())
      .get('/api/billing/subscription')
      .set(headers(target))
      .expect('Cache-Control', 'no-store')
      .expect(200);
    expect(res.body.entitlement.allowed).toBe(false);
  });
});
