import { Test } from '@nestjs/testing';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { ValidationPipe } from '@nestjs/common';
import { StorefrontPublicController } from './storefront.controller';
import { StorefrontPaymentService } from './storefront-payment.service';
import { PublicRateLimitGuard } from '../security/public-rate-limit.guard';
import {
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  StorefrontStatus,
  SubscriptionStatus,
  SystemMode,
} from '@prisma/client';
import { BillingEntitlementService } from '../billing/billing-entitlement.service';
import { StorefrontService } from './storefront.service';

// Exercise the real billing policy through the public store resolver, rather
// than mocking an already-authorized entitlement (the gap in the old tests).
describe('Public storefront with real tenant billing policy', () => {
  const previous = { ...process.env };
  afterEach(() => {
    process.env = { ...previous };
    jest.restoreAllMocks();
  });
  function setup() {
    const store = {
      id: 'store-a',
      tenantId: 'tenant-a',
      branchId: 'branch-a',
      publicSlug: 'maximus-4',
      publicName: 'Maximus 4',
      status: StorefrontStatus.active as StorefrontStatus,
      branch: { isActive: true },
      tenant: { mode: SystemMode.padrao as SystemMode },
      orderingEnabled: true,
      pickupEnabled: true,
    };
    const prisma = {
      product: { groupBy: jest.fn().mockResolvedValue([]) },
      storefront: { findUnique: jest.fn().mockResolvedValue(store) },
      storefrontSlugRedirect: {
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
      },
      tenant: { findUnique: jest.fn().mockResolvedValue({ ownerPlanAccess: 'NORMAL' as string }) },
      subscription: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ status: SubscriptionStatus.expired }),
      },
      storefrontProduct: {
        count: jest.fn().mockResolvedValue(13),
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    const tenancy = {
      resolve: jest
        .fn()
        .mockResolvedValue({ tenantId: 'tenant-a', branchId: 'branch-a' }),
    };
    const service = new StorefrontService(
      prisma as never,
      tenancy as never,
      new BillingEntitlementService(prisma as never),
      {} as never,
      {} as never,
    );
    process.env.STOREFRONT_PUBLIC_READ_ENABLED = 'true';
    process.env.STOREFRONT_ORDERING_ENABLED = 'true';
    process.env.BILLING_ENFORCEMENT_ENABLED = 'false';
    return { service, prisma, store };
  }
  it('releases the same saved store to anonymous catalog access when rollout enforcement is off', async () => {
    const { service, prisma } = setup();
    const admin = await service.getAdmin({ id: 'admin' } as never, 'branch-a');
    expect(admin.publicAvailability.available).toBe(true);
    expect(await service.getPublic('maximus-4')).toMatchObject({
      store: { name: 'Maximus 4' },
    });
    const catalog = await service.listPublicProducts('maximus-4', { page: 2 });
    expect(catalog).toMatchObject({
      page: 2,
      pageSize: 12,
      total: 13,
      totalPages: 2,
    });
    expect(prisma.storefrontProduct.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          storefrontId: 'store-a',
          product: { tenantId: 'tenant-a', branchId: 'branch-a' },
        }),
        skip: 12,
        take: 13,
      }),
    );
    expect(prisma.subscription.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: 'tenant-a' } }),
    );
  });
  it('accepts the special plan without a financial subscription and enforces owner revocation', async () => {
    const { service, prisma } = setup();
    prisma.tenant.findUnique.mockResolvedValue({ ownerPlanAccess: 'SPECIAL' });
    await expect(service.getPublic('maximus-4')).resolves.toMatchObject({ store: { name: 'Maximus 4' } });
    prisma.tenant.findUnique.mockResolvedValue({ ownerPlanAccess: 'REVOKED' });
    await expect(service.getPublic('maximus-4')).rejects.toMatchObject({ status: 404 });
  });

  it('serves product data over the real anonymous HTTP route without exposing internal identifiers', async () => {
    const { service, prisma } = setup();
    prisma.storefrontProduct.findMany.mockResolvedValue(
      Array.from({ length: 13 }, (_, i) => ({
        id: `listing-${i}`,
        publicSlug: `produto-${i}`,
        product: {
          name: `Produto ${i}`,
          description: 'Atualizado',
          salePriceCents: 1132,
          quantity: 15,
          unit: 'UN',
          images: [],
        },
      })) as never,
    );
    const module = await Test.createTestingModule({
      controllers: [StorefrontPublicController],
      providers: [
        { provide: StorefrontService, useValue: service },
        { provide: StorefrontPaymentService, useValue: {} },
      ],
    })
      .overrideGuard(PublicRateLimitGuard)
      .useValue({ canActivate: () => true })
      .compile();
    const app = module.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
    );
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
    const server = app.getHttpAdapter().getInstance();
    try {
      const response = await server.inject({
        url: '/api/public/storefronts/maximus-4/products?page=1',
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.products).toHaveLength(12);
      expect(body.products[0]).toMatchObject({
        name: 'Produto 0',
        priceCents: 1132,
        available: true,
      });
      expect(body.store.name).toBe('Maximus 4');
      expect(JSON.stringify(body)).not.toMatch(
        /tenantId|branchId|subscription/,
      );
      expect(
        (
          await server.inject({
            url: '/api/public/storefronts/maximus-4/products?page=0',
          })
        ).statusCode,
      ).toBe(400);
      expect((await server.inject({ url: '/api/storefront' })).statusCode).toBe(
        404,
      );
    } finally {
      await app.close();
    }
  });
  it('keeps a denied subscription private and correlates the reason without leaking it to visitors', async () => {
    const { service } = setup();
    process.env.BILLING_ENFORCEMENT_ENABLED = 'true';
    const logger = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    await expect(service.getPublic('maximus-4', 'request-123')).rejects.toThrow(
      'Loja nao encontrada.',
    );
    expect(logger).toHaveBeenCalledWith(
      JSON.stringify({
        event: 'storefront_public_unavailable',
        reason: 'SUBSCRIPTION_EXPIRED',
        requestId: 'request-123',
      }),
    );
    const admin = await service.getAdmin({ id: 'admin' } as never);
    expect(admin.publicAvailability).toMatchObject({
      available: false,
      code: 'SUBSCRIPTION_EXPIRED',
    });
  });
  it.each(['paused', 'inactive', 'preview', 'disabled'])(
    'retains the %s restriction even when billing enforcement is off',
    async (restriction) => {
      const { service, store } = setup();
      if (restriction === 'paused') store.status = StorefrontStatus.paused;
      if (restriction === 'inactive') store.branch.isActive = false;
      if (restriction === 'preview')
        store.tenant.mode = SystemMode.visualizacao;
      if (restriction === 'disabled')
        process.env.STOREFRONT_PUBLIC_READ_ENABLED = 'false';
      await expect(service.getPublic('maximus-4')).rejects.toBeInstanceOf(
        restriction === 'disabled'
          ? ServiceUnavailableException
          : NotFoundException,
      );
    },
  );
  it('preserves permanent aliases and does not authorize missing stores', async () => {
    const { service, prisma, store } = setup();
    prisma.storefront.findUnique.mockResolvedValue(null as never);
    prisma.storefrontSlugRedirect.findUnique.mockResolvedValue({
      expiresAt: null,
      storefront: store,
    });
    expect(await service.getPublic('antigo')).toMatchObject({
      store: { name: 'Maximus 4' },
    });
    prisma.storefrontSlugRedirect.findUnique.mockResolvedValue(null);
    await expect(service.getPublic('inexistente')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
