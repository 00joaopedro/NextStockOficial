import { CanActivate, ExecutionContext, Injectable, RequestMethod, UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { AppController } from './app.controller';
import { registerPublicStatic } from './static/public-static';
import { OwnerPlanAccessController } from './billing/owner-plan-access.controller';
import { OwnerPlanAccessService } from './billing/owner-plan-access.service';
import { AppService } from './app.service';
import { DevSuperAdminGuard } from './auth/dev-super-admin.guard';
import { JwtAuthGuard } from './auth/jwt-auth.guard';

@Injectable()
class HeaderJwtGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const userType = request.headers['x-test-user'];

    if (!userType) {
      throw new UnauthorizedException('Sessao invalida ou ausente.');
    }

    request.user =
      userType === 'dev'
        ? {
            id: 'dev-id',
            email: 'dev@example.com',
            role: 'superAdmin',
            roles: ['superAdmin'],
            isSuperAdmin: true,
          }
        : {
            id: 'admin-id',
            email: 'admin@example.com',
            role: 'Admin',
            roles: ['Admin'],
            isSuperAdmin: false,
          };

    return true;
  }
}

describe('GET /dev.html protection', () => {
  let app: NestFastifyApplication;
  const lookup = jest.fn().mockResolvedValue({ name: 'Conta de teste' });

  beforeEach(async () => {
    process.env.DEV_SUPER_ADMIN_EMAILS = 'dev@example.com';
    process.env.DEV_SUPER_ADMIN_USER_IDS = '';

    const moduleRef = await Test.createTestingModule({
      controllers: [AppController, OwnerPlanAccessController],
      providers: [
        AppService,
        { provide: OwnerPlanAccessService, useValue: { lookup } },
        DevSuperAdminGuard,
        JwtAuthGuard,
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useClass(HeaderJwtGuard)
      .compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
    );
    app.setGlobalPrefix('api', {
      exclude: ['dev.html', 'parceiros.html', 'acesso.html'].map(path => ({ path, method: RequestMethod.GET })),
    });
    await registerPublicStatic(app.getHttpAdapter().getInstance());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it('serves the owner page only to the configured Dev profile', async () => {
    const previous = process.env.PLAN_ACCESS_OWNER_PROFILE_ID;
    try {
      process.env.PLAN_ACCESS_OWNER_PROFILE_ID = 'different-owner';
      expect((await app.inject({ method: 'GET', url: '/acesso.html' })).statusCode).toBe(401);
      for (const user of ['admin', 'dev']) {
        expect((await app.inject({
          method: 'GET', url: '/acesso.html', headers: { 'x-test-user': user },
        })).statusCode).toBe(403);
      }
      process.env.PLAN_ACCESS_OWNER_PROFILE_ID = 'dev-id';
      const response = await app.inject({
        method: 'GET', url: '/acesso.html', headers: { 'x-test-user': 'dev' },
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body).toContain('Liberar plano especial');
    } finally {
      if (previous === undefined) delete process.env.PLAN_ACCESS_OWNER_PROFILE_ID;
      else process.env.PLAN_ACCESS_OWNER_PROFILE_ID = previous;
    }
  });

  it('rejects unauthenticated lookups and only lets the owner submit a valid email', async () => {
    const previous = process.env.PLAN_ACCESS_OWNER_PROFILE_ID;
    process.env.PLAN_ACCESS_OWNER_PROFILE_ID = 'dev-id';
    lookup.mockClear();
    try {
      const request = { method: 'POST' as const, url: '/api/owner/plan-access/lookup', payload: { email: '  USER@example.com  ' } };
      expect((await app.inject(request)).statusCode).toBe(401);
      expect((await app.inject({ ...request, headers: { 'x-test-user': 'admin' } })).statusCode).toBe(403);
      expect((await app.inject({
        ...request, payload: { email: 'invalid' }, headers: { 'x-test-user': 'dev' },
      })).statusCode).toBe(400);
      expect(lookup).not.toHaveBeenCalled();
      expect((await app.inject({ ...request, headers: { 'x-test-user': 'dev' } })).statusCode).toBe(201);
      expect(lookup).toHaveBeenCalledWith('USER@example.com');
    } finally {
      if (previous === undefined) delete process.env.PLAN_ACCESS_OWNER_PROFILE_ID;
      else process.env.PLAN_ACCESS_OWNER_PROFILE_ID = previous;
    }
  });

  it('sem login nao entrega HTML', async () => {
    const response = await app.inject({ method: 'GET', url: '/dev.html' });

    expect(response.statusCode).toBe(401);
    expect(response.body).not.toContain('NextStock Dev');
  });

  it('admin comum nao entrega HTML', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/dev.html',
      headers: { 'x-test-user': 'admin' },
    });

    expect(response.statusCode).toBe(403);
    expect(response.body).not.toContain('NextStock Dev');
  });

  it('Dev SuperAdmin entrega HTML', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/dev.html',
      headers: { 'x-test-user': 'dev' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('NextStock Dev');
  });

  it('protege parceiros.html com a mesma allowlist Dev', async () => {
    const anonymous = await app.inject({
      method: 'GET',
      url: '/parceiros.html',
    });
    const admin = await app.inject({
      method: 'GET',
      url: '/parceiros.html',
      headers: { 'x-test-user': 'admin' },
    });
    const dev = await app.inject({
      method: 'GET',
      url: '/parceiros.html',
      headers: { 'x-test-user': 'dev' },
    });

    expect(anonymous.statusCode).toBe(401);
    expect(admin.statusCode).toBe(403);
    expect(dev.statusCode).toBe(200);
    expect(dev.body).toContain('Control-plane comercial do NextStock');
  });
});
