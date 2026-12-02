import { PrismaClient, Role, SystemMode, SystemType } from '@prisma/client';
import * as request from 'supertest';
import {
  createBranch,
  createMembership,
  createProfile,
  createTenant,
} from '../factories/security.factory';
import { createSecurityHttpApp } from '../helpers/security-http-app';
import {
  assertSafeTestDatabaseUrl,
  hasSecurityTestDatabase,
} from '../helpers/test-database.guard';

const describeDatabase = hasSecurityTestDatabase() ? describe : describe.skip;

describeDatabase('Pix profile isolation and concurrency', () => {
  const prisma = hasSecurityTestDatabase()
    ? new PrismaClient({
        datasourceUrl: assertSafeTestDatabaseUrl(
          process.env.SECURITY_TEST_DATABASE_URL,
        ),
      })
    : null;
  let app: any;
  let admin: any;
  let seller: any;
  let branch: any;
  let foreignBranch: any;
  const payload = {
    keyType: 'EMAIL',
    key: 'pix@example.test',
    receiverName: 'LOJA DE TESTE',
    receiverCity: 'BELEM',
    revision: null,
  };
  const auth = (profile: any, branchId = branch.id) => ({
    'x-test-user-id': profile.id,
    origin: 'http://security.test',
    'x-nextstock-branch-id': branchId,
  });

  beforeAll(async () => {
    if (!prisma) return;
    const fixture = await createSecurityHttpApp();
    app = fixture.app;
    const tenant = await createTenant(prisma);
    const foreignTenant = await createTenant(prisma);
    branch = await createBranch(prisma, tenant);
    foreignBranch = await createBranch(prisma, foreignTenant);
    admin = await createProfile(prisma, {
      role: Role.Admin,
      tenantId: tenant.id,
    });
    seller = await createProfile(prisma, {
      role: Role.Vendedor,
      tenantId: tenant.id,
    });
    for (const [profile, role] of [
      [admin, Role.Admin],
      [seller, Role.Vendedor],
    ] as const) {
      await createMembership(prisma, profile, tenant, branch, role);
      fixture.registerUser({
        id: profile.id,
        email: profile.email,
        role,
        tenantId: tenant.id,
        branchId: branch.id,
        mode: SystemMode.padrao,
        systemType: SystemType.padrao,
      });
    }
  });

  afterAll(async () => {
    await app?.close();
    try {
      // Other suites use the same CI queue. Remove only this fixture's events.
      if (prisma && branch) {
        await prisma.auditOutboxEvent.deleteMany({
          where: { branchId: branch.id },
        });
      }
    } finally {
      await prisma?.$disconnect();
    }
  });

  it('nega acesso anônimo, vendedor e filial estrangeira', async () => {
    expect(
      (await request(app.getHttpServer()).get('/api/profile/pix')).status,
    ).toBe(401);
    expect(
      (
        await request(app.getHttpServer())
          .get('/api/profile/pix')
          .set(auth(seller))
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app.getHttpServer())
          .patch('/api/profile/pix')
          .set(auth(admin, foreignBranch.id))
          .send(payload)
      ).status,
    ).toBe(403);
    expect(
      await prisma!.branchPixSettings.count({
        where: { branchId: foreignBranch.id },
      }),
    ).toBe(0);
  });

  it('mantém uma única chave ao receber dois cadastros simultâneos', async () => {
    const responses = await Promise.all([
      request(app.getHttpServer())
        .patch('/api/profile/pix')
        .set(auth(admin))
        .send(payload),
      request(app.getHttpServer())
        .patch('/api/profile/pix')
        .set(auth(admin))
        .send(payload),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 409,
    ]);
    expect(
      await prisma!.branchPixSettings.count({ where: { branchId: branch.id } }),
    ).toBe(1);
    const response = await request(app.getHttpServer())
      .get('/api/profile/pix')
      .set(auth(admin));
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.pix.key).toBe(payload.key);
    const events = await prisma!.auditOutboxEvent.findMany({
      where: { branchId: branch.id, eventType: 'profile.pix.changed' },
    });
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain(payload.key);
  });

  it('somente uma edição vence e exclusão antiga não apaga a chave atual', async () => {
    const original = await request(app.getHttpServer())
      .get('/api/profile/pix')
      .set(auth(admin));
    const revision = original.body.pix.revision;
    const responses = await Promise.all([
      request(app.getHttpServer())
        .patch('/api/profile/pix')
        .set(auth(admin))
        .send({ ...payload, key: 'first@example.test', revision }),
      request(app.getHttpServer())
        .patch('/api/profile/pix')
        .set(auth(admin))
        .send({ ...payload, key: 'second@example.test', revision }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 409,
    ]);
    expect(
      (
        await request(app.getHttpServer())
          .delete('/api/profile/pix')
          .set(auth(admin))
          .send({ revision })
      ).status,
    ).toBe(409);
    const current = await request(app.getHttpServer())
      .get('/api/profile/pix')
      .set(auth(admin));
    expect(
      (
        await request(app.getHttpServer())
          .delete('/api/profile/pix')
          .set(auth(admin))
          .send({ revision: current.body.pix.revision })
      ).status,
    ).toBe(200);
    const recreated = await request(app.getHttpServer())
      .patch('/api/profile/pix')
      .set(auth(admin))
      .send(payload);
    expect(recreated.status).toBe(200);
    expect(
      (
        await request(app.getHttpServer())
          .delete('/api/profile/pix')
          .set(auth(admin))
          .send({ revision: current.body.pix.revision })
      ).status,
    ).toBe(409);
  });

  it('bloqueia alterações em uma filial em modo visualização', async () => {
    await prisma!.tenant.update({
      where: { id: branch.tenantId },
      data: { mode: SystemMode.visualizacao },
    });
    const response = await request(app.getHttpServer())
      .patch('/api/profile/pix')
      .set(auth(admin))
      .send(payload);
    expect(response.status).toBe(403);
  });
});
