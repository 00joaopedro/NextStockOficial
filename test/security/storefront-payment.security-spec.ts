import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import multipart from '@fastify/multipart';
import {
  OrderStatus,
  PixKeyType,
  PrismaClient,
  StorefrontStatus,
  StoredFileScanStatus,
  StoredFileVisibility,
  SystemMode,
  Role,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import { BillingEntitlementService } from '../../src/billing/billing-entitlement.service';
import { storefrontDiagnostic } from '../../src/storefront/storefront-diagnostic';
import { ProfilePixService } from '../../src/profile/profile-pix.service';
import { OrdersService } from '../../src/orders/orders.service';
import { SalesService } from '../../src/sales/sales.service';
import { TenantContextService } from '../../src/tenancy/tenant-context.service';
import { AuditOutboxService } from '../../src/audit/audit-outbox.service';
import { StorefrontPublicController } from '../../src/storefront/storefront.controller';
import { StorefrontService } from '../../src/storefront/storefront.service';
import { StorefrontPaymentService } from '../../src/storefront/storefront-payment.service';
import { PublicRateLimitGuard } from '../../src/security/public-rate-limit.guard';
import {
  createBranch,
  createProduct,
  createTenant,
  createProfile,
  createMembership,
} from '../factories/security.factory';
import {
  assertSafeTestDatabaseUrl,
  hasSecurityTestDatabase,
} from '../helpers/test-database.guard';

const describeDatabase = hasSecurityTestDatabase() ? describe : describe.skip;

describeDatabase('Public Pix checkout and receipt isolation', () => {
  const prisma = hasSecurityTestDatabase()
    ? new PrismaClient({
        datasourceUrl: assertSafeTestDatabaseUrl(
          process.env.SECURITY_TEST_DATABASE_URL,
        ),
      })
    : null;
  let app: NestFastifyApplication;
  let fixture: any;
  let storage: any;
  let billingState: any;
  let admin: any;
  let orders: OrdersService;
  let sales: SalesService;
  const previousRead = process.env.STOREFRONT_PUBLIC_READ_ENABLED;
  const previousOrdering = process.env.STOREFRONT_ORDERING_ENABLED;

  beforeAll(() => {
    process.env.STOREFRONT_PUBLIC_READ_ENABLED = 'true';
    process.env.STOREFRONT_ORDERING_ENABLED = 'true';
  });

  beforeEach(async () => {
    const tenant = await createTenant(prisma!);
    const branch = await createBranch(prisma!, tenant);
    const profile = await createProfile(prisma!, {
      tenantId: tenant.id,
      role: Role.Admin,
    });
    await createMembership(prisma!, profile, tenant, branch, Role.Admin);
    admin = {
      id: profile.id,
      tenantId: tenant.id,
      branchId: branch.id,
      role: Role.Admin,
    };
    const product = await createProduct(prisma!, { tenant, branch });
    await prisma!.product.update({
      where: { id: product.id },
      data: { quantity: 100, salePriceCents: 1132 },
    });
    const store = await prisma!.storefront.create({
      data: {
        tenantId: tenant.id,
        branchId: branch.id,
        publicSlug: 'pix-' + randomUUID(),
        publicName: 'Loja de teste',
        status: StorefrontStatus.active,
        orderingEnabled: true,
        pickupEnabled: true,
      },
    });
    const listing = await prisma!.storefrontProduct.upsert({
      where: {
        storefrontId_productId: {
          storefrontId: store.id,
          productId: product.id,
        },
      },
      update: { publicSlug: 'abacaxi' },
      create: {
        storefrontId: store.id,
        productId: product.id,
        publicSlug: 'abacaxi',
        isPublished: true,
        availableForOnlineOrder: true,
      },
    });
    await prisma!.branchPixSettings.create({
      data: {
        tenantId: tenant.id,
        branchId: branch.id,
        keyType: PixKeyType.EMAIL,
        key: 'original@example.test',
        receiverName: 'LOJA DE TESTE',
        receiverCity: 'BELEM',
      },
    });
    fixture = { tenant, branch, product, store, listing };
    storage = {
      getProductImageUrl: jest.fn(),
      uploadOrderReceipt: jest.fn(async (input) =>
        prisma!.storedFile.create({
          data: {
            tenantId: input.tenantId,
            branchId: input.branchId,
            module: 'order-receipts',
            targetType: 'order',
            targetId: input.orderId,
            bucket: 'expense-files',
            storagePath: input.tenantId + '/' + randomUUID(),
            sizeBytes: BigInt(input.file.buffer.length),
            mimeType: 'image/png',
            visibility: StoredFileVisibility.SIGNED_ONLY,
            scanStatus: StoredFileScanStatus.NOT_REQUIRED,
          },
        }),
      ),
      removeOrderReceiptFile: jest.fn(),
      getOrderReceiptUrl: jest
        .fn()
        .mockResolvedValue('https://private.example/signed'),
    };
    billingState = {
      allowed: true,
      reason: 'TRIAL_ACTIVE',
      subscription: { id: 'trial' },
    };
    const audit = new AuditOutboxService(prisma as any);
    const storefront = new StorefrontService(
      prisma as any,
      {} as any,
      {
        forTenantAccess: () => Promise.resolve(billingState),
      } as any,
      storage,
      audit,
    );
    const payments = new StorefrontPaymentService(
      prisma as any,
      storefront,
      storage,
      audit,
    );
    const context = new TenantContextService(prisma as any, {} as any);
    sales = new SalesService(prisma as any, context, storage, {} as any);
    orders = new OrdersService(prisma as any, context, sales, storage);
    const module = await Test.createTestingModule({
      controllers: [StorefrontPublicController],
      providers: [
        { provide: StorefrontService, useValue: storefront },
        { provide: StorefrontPaymentService, useValue: payments },
      ],
    })
      .overrideGuard(PublicRateLimitGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
    );
    await app.register(multipart, { attachFieldsToBody: false });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.setGlobalPrefix('api');
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterEach(async () => {
    await app?.close();
    if (prisma && fixture)
      await prisma.auditOutboxEvent.deleteMany({
        where: { tenantId: fixture.tenant.id },
      });
  });

  afterAll(async () => {
    if (previousRead === undefined)
      delete process.env.STOREFRONT_PUBLIC_READ_ENABLED;
    else process.env.STOREFRONT_PUBLIC_READ_ENABLED = previousRead;
    if (previousOrdering === undefined)
      delete process.env.STOREFRONT_ORDERING_ENABLED;
    else process.env.STOREFRONT_ORDERING_ENABLED = previousOrdering;
    await prisma?.$disconnect();
  });

  function createOrder(paymentMethod = 'pix', key = randomUUID()) {
    return app.inject({
      method: 'POST',
      url: '/api/public/storefronts/' + fixture.store.publicSlug + '/orders',
      headers: { 'idempotency-key': key },
      payload: {
        customerName: 'Cliente',
        customerPhone: '11999990000',
        fulfillmentType: 'pickup',
        paymentMethod,
        items: [{ productSlug: 'abacaxi', quantity: 1 }],
      },
    });
  }

  function payment(order: any, token = order.trackingToken) {
    return app.inject({
      method: 'GET',
      url:
        '/api/public/storefronts/' +
        fixture.store.publicSlug +
        '/orders/' +
        order.reference +
        '/payment',
      headers: { 'x-storefront-order-token': token },
    });
  }

  function upload(order: any, token = order.trackingToken) {
    const boundary = 'receipt-boundary';
    return app.inject({
      method: 'POST',
      url:
        '/api/public/storefronts/' +
        fixture.store.publicSlug +
        '/orders/' +
        order.reference +
        '/receipt',
      headers: {
        'x-storefront-order-token': token,
        'content-type': 'multipart/form-data; boundary=' + boundary,
      },
      payload: Buffer.concat([
        Buffer.from(
          '--' +
            boundary +
            '\r\nContent-Disposition: form-data; name="file"; filename="receipt.png"\r\nContent-Type: image/png\r\n\r\n',
        ),
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        Buffer.from('\r\n--' + boundary + '--\r\n'),
      ]),
    });
  }

  it('aceita três pedidos independentes e repete a mesma solicitação sem duplicar', async () => {
    const key = randomUUID();
    const first = (await createOrder('pix', key)).json().order;
    const replay = (await createOrder('pix', key)).json().order;
    expect(replay.reference).toBe(first.reference);
    const cash = (await createOrder('cash')).json().order;
    const third = (await createOrder()).json().order;
    expect(
      new Set([first.reference, cash.reference, third.reference]).size,
    ).toBe(3);
    expect((await createOrder()).statusCode).toBe(409);
    expect(
      (
        await prisma!.product.findUniqueOrThrow({
          where: { id: fixture.product.id },
        })
      ).quantity,
    ).toBe(97);
    expect((await payment(cash)).json().pix).toBeNull();
  });

  it('usa preço do servidor e preserva o Pix anterior ao editar a chave', async () => {
    const order = (await createOrder()).json().order;
    const original = (await payment(order)).json();
    expect(original.totalCents).toBe(1132);
    expect(original.pix.copyPaste).toContain('original@example.test');
    expect(original.pix.qrCode).toMatch(/^data:image\/png;base64,/);
    await prisma!.branchPixSettings.update({
      where: { branchId: fixture.branch.id },
      data: { key: 'new@example.test' },
    });
    expect((await payment(order)).json().pix.copyPaste).toBe(
      original.pix.copyPaste,
    );
  });

  it('nega token de outro pedido e mantém comprovante vinculado sem marcar pago', async () => {
    const first = (await createOrder()).json().order;
    const second = (await createOrder()).json().order;
    expect((await payment(first, second.trackingToken)).statusCode).toBe(404);
    expect((await upload(first, second.trackingToken)).statusCode).toBe(404);
    expect(storage.uploadOrderReceipt).not.toHaveBeenCalled();
    expect((await upload(first)).statusCode).toBe(201);
    expect((await upload(first)).statusCode).toBe(201);
    expect(storage.uploadOrderReceipt).toHaveBeenCalledTimes(1);
    const saved = await prisma!.order.findFirstOrThrow({
      where: { publicReference: first.reference },
      include: { paymentReceipt: true },
    });
    expect(saved.status).toBe(OrderStatus.pending);
    expect(saved.paymentReceipt?.tenantId).toBe(fixture.tenant.id);
    const wrongDownload = await app.inject({
      method: 'GET',
      url:
        '/api/public/storefronts/' +
        fixture.store.publicSlug +
        '/orders/' +
        first.reference +
        '/receipt',
      headers: { 'x-storefront-order-token': second.trackingToken },
    });
    expect(wrongDownload.statusCode).toBe(404);
  });

  it('desfaz estoque uma única vez ao cancelar e desativa o QR', async () => {
    const order = (await createOrder()).json().order;
    const cancel = () =>
      app.inject({
        method: 'DELETE',
        url:
          '/api/public/storefronts/' +
          fixture.store.publicSlug +
          '/orders/' +
          order.reference,
        headers: { 'x-storefront-order-token': order.trackingToken },
      });
    expect((await cancel()).statusCode).toBe(200);
    expect((await cancel()).statusCode).toBe(200);
    expect(
      (
        await prisma!.product.findUniqueOrThrow({
          where: { id: fixture.product.id },
        })
      ).quantity,
    ).toBe(100);
    expect((await payment(order)).json().pix).toBeNull();
    expect((await upload(order)).statusCode).toBe(409);
  });

  it('oculta a loja se o tenant passar para visualização', async () => {
    await prisma!.tenant.update({
      where: { id: fixture.tenant.id },
      data: { mode: SystemMode.visualizacao },
    });
    expect(
      (
        await app.inject({
          method: 'GET',
          url:
            '/api/public/storefronts/' + fixture.store.publicSlug + '/products',
        })
      ).statusCode,
    ).toBe(404);
  });
  it('confirma sem duplicar venda, preserva estoque e mantém pago após entrega', async () => {
    const entry = (await createOrder()).json().order;
    const saved = await prisma!.order.findFirstOrThrow({
      where: { publicReference: entry.reference },
    });
    await Promise.all(
      Array.from({ length: 5 }, () => orders.confirmPayment(admin, saved.id)),
    );
    expect(await prisma!.sale.count({ where: { orderId: saved.id } })).toBe(1);
    expect(
      await prisma!.securityAuditEvent.count({
        where: { targetId: saved.id, eventType: 'order.payment_confirmed' },
      }),
    ).toBe(1);
    await orders.deliver(admin, saved.id);
    expect((await orders.findOne(admin, saved.id)).order).toMatchObject({
      status: 'delivered',
      paymentStatus: 'paid',
    });
    expect((await payment(entry)).json()).toMatchObject({
      paymentStatus: 'paid',
      canPay: false,
      pix: null,
    });
    expect(
      (
        await prisma!.product.findUniqueOrThrow({
          where: { id: fixture.product.id },
        })
      ).quantity,
    ).toBe(99);
  });
  it('permite receber depois da entrega sem tornar o comprovante uma confirmação', async () => {
    const entry = (await createOrder('pix')).json().order;
    const saved = await prisma!.order.findFirstOrThrow({
      where: { publicReference: entry.reference },
    });
    await orders.deliver(admin, saved.id);
    expect((await payment(entry)).json()).toMatchObject({
      paymentStatus: 'unpaid',
      canPay: true,
      canCancel: false,
    });
    expect((await upload(entry)).statusCode).toBe(201);
    expect((await orders.findOne(admin, saved.id)).order).toMatchObject({
      paymentStatus: 'unpaid',
      paymentReceipt: { scanStatus: 'NOT_REQUIRED' },
    });
    expect(await orders.paymentReceipt(admin, saved.id)).toEqual({
      url: 'https://private.example/signed',
    });
    await orders.confirmPayment(admin, saved.id);
    expect((await payment(entry)).json()).toMatchObject({
      status: 'delivered',
      paymentStatus: 'paid',
      canPay: false,
    });
  });
  it('nega papel revogado, outra filial e pedido expirado nas rotas de confirmação', async () => {
    const entry = (await createOrder()).json().order;
    const saved = await prisma!.order.findFirstOrThrow({
      where: { publicReference: entry.reference },
    });
    await expect(orders.confirmPayment(undefined, saved.id)).rejects.toThrow();
    const branch = await createBranch(prisma!, fixture.tenant);
    await expect(
      orders.paymentReceipt(admin, saved.id, branch.id),
    ).rejects.toThrow();
    await prisma!.tenantMember.updateMany({
      where: { userProfileId: admin.id },
      data: { role: Role.Vendedor },
    });
    await expect(orders.confirmPayment(admin, saved.id)).rejects.toThrow();
    await expect(sales.createFromOrder(admin, saved.id)).rejects.toThrow();
    await prisma!.tenantMember.updateMany({
      where: { userProfileId: admin.id },
      data: { role: Role.Admin },
    });
    await prisma!.order.update({
      where: { id: saved.id },
      data: { reservationExpiresAt: new Date(0) },
    });
    await expect(orders.confirmPayment(admin, saved.id)).rejects.toThrow();
    await expect(orders.deliver(admin, saved.id)).rejects.toThrow();
    expect(await prisma!.sale.count({ where: { orderId: saved.id } })).toBe(0);
  });
  it('salva cor por filial, publica e preserva ao omitir o campo', async () => {
    const context = new TenantContextService(prisma as any, {} as any);
    const service = new StorefrontService(
      prisma as any,
      context,
      new BillingEntitlementService(prisma as any),
      storage,
      new AuditOutboxService(prisma as any),
    );
    const dto = {
      branchId: fixture.branch.id,
      publicName: 'Loja nova',
      publicSlug: fixture.store.publicSlug,
      titleColor: '#Ab12Cd',
      status: StorefrontStatus.active,
      orderingEnabled: true,
      pickupEnabled: true,
      deliveryEnabled: false,
    };
    await service.upsertAdmin(admin, dto);
    expect(
      (
        await prisma!.storefront.findUniqueOrThrow({
          where: { id: fixture.store.id },
        })
      ).titleColor,
    ).toBe('#ab12cd');
    const response = await app.inject({
      method: 'GET',
      url: '/api/public/storefronts/' + fixture.store.publicSlug + '/products',
    });
    expect(response.json().store).toMatchObject({
      name: 'Loja nova',
      titleColor: '#ab12cd',
    });
    await service.upsertAdmin(admin, { ...dto, titleColor: undefined });
    expect(
      (
        await prisma!.storefront.findUniqueOrThrow({
          where: { id: fixture.store.id },
        })
      ).titleColor,
    ).toBe('#ab12cd');
    await service.upsertAdmin(admin, { ...dto, titleColor: '#000000' });
    expect(
      (
        await prisma!.storefront.findUniqueOrThrow({
          where: { id: fixture.store.id },
        })
      ).titleColor,
    ).toBe('#000000');
  });
  it('mantém endereço antigo sem expiração e permite remover links preservando pedidos', async () => {
    const entry = (await createOrder()).json().order;
    const service = new StorefrontService(
      prisma as any,
      new TenantContextService(prisma as any, {} as any),
      new BillingEntitlementService(prisma as any),
      storage,
      new AuditOutboxService(prisma as any),
    );
    const oldSlug = fixture.store.publicSlug;
    const newSlug = oldSlug + '-nova';
    const dto = {
      branchId: fixture.branch.id,
      publicSlug: newSlug,
      publicName: 'Loja nova',
      status: StorefrontStatus.active,
      orderingEnabled: true,
      pickupEnabled: true,
      deliveryEnabled: false,
    };
    await service.upsertAdmin(admin, dto);
    expect(
      (
        await prisma!.storefrontSlugRedirect.findUniqueOrThrow({
          where: { oldSlug },
        })
      ).expiresAt,
    ).toBeNull();
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/public/storefronts/' + oldSlug,
        })
      ).statusCode,
    ).toBe(200);
    await service.deleteAlias(admin, oldSlug);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/public/storefronts/' + oldSlug,
        })
      ).statusCode,
    ).toBe(404);
    await service.deletePublicLink(admin);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/public/storefronts/' + newSlug,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      await prisma!.order.count({
        where: { publicReference: entry.reference },
      }),
    ).toBe(1);
    await service.upsertAdmin(admin, {
      ...dto,
      publicSlug: newSlug + '-recriada',
    });
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/public/storefronts/' + newSlug,
        })
      ).statusCode,
    ).toBe(404);
  });
  it('publica produtos sem seleção e reflete edição de nome e preço', async () => {
    const product = await createProduct(prisma!, {
      tenant: fixture.tenant,
      branch: fixture.branch,
    });
    await prisma!.product.update({
      where: { id: product.id },
      data: { name: 'Produto atualizado', salePriceCents: 2575 },
    });
    const response = await app.inject({
      method: 'GET',
      url: '/api/public/storefronts/' + fixture.store.publicSlug + '/products',
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().products).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'Produto atualizado',
          priceCents: 2575,
        }),
      ]),
    );
    const listing = await prisma!.storefrontProduct.findUniqueOrThrow({
      where: {
        storefrontId_productId: {
          storefrontId: fixture.store.id,
          productId: product.id,
        },
      },
    });
    await prisma!.storefrontProduct.update({
      where: { id: listing.id },
      data: {
        isPublished: false,
        availableForOnlineOrder: false,
        publicName: 'Nome antigo',
      },
    });
    const fresh = await app.inject({
      method: 'GET',
      url: '/api/public/storefronts/' + fixture.store.publicSlug + '/products',
    });
    expect(fresh.json().products).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'Produto atualizado',
          available: true,
        }),
      ]),
    );
  });

  it('calcula e restaura estoque decimal sem arredondar a quantidade comprada', async () => {
    await prisma!.product.update({
      where: { id: fixture.product.id },
      data: { isWeighable: true, quantityDecimal: 10.5, unit: 'KG' },
    });
    const result = await app.inject({
      method: 'POST',
      url: '/api/public/storefronts/' + fixture.store.publicSlug + '/orders',
      headers: { 'idempotency-key': randomUUID() },
      payload: {
        customerName: 'Cliente',
        customerPhone: '11999990000',
        fulfillmentType: 'pickup',
        paymentMethod: 'pix',
        items: [{ productSlug: 'abacaxi', quantity: 0.25 }],
      },
    });
    expect(result.statusCode).toBe(201);
    const entry = result.json().order;
    expect(entry.totalCents).toBe(283);
    expect(
      Number(
        (
          await prisma!.product.findUniqueOrThrow({
            where: { id: fixture.product.id },
          })
        ).quantityDecimal,
      ),
    ).toBe(10.25);
    const saved = await prisma!.order.findFirstOrThrow({
      where: { publicReference: entry.reference },
    });
    expect(
      (await orders.findOne(admin, saved.id)).order.items[0].quantity,
    ).toBe(0.25);
    await orders.cancel(admin, saved.id, {});
    await orders.cancel(admin, saved.id, {});
    expect(
      Number(
        (
          await prisma!.product.findUniqueOrThrow({
            where: { id: fixture.product.id },
          })
        ).quantityDecimal,
      ),
    ).toBe(10.5);
  });

  it('troca Pix preservando pedidos anteriores e mostra pendentes ao administrador', async () => {
    const first = (await createOrder()).json().order;
    const pix = new ProfilePixService(
      prisma as any,
      new TenantContextService(prisma as any, {} as any),
      new AuditOutboxService(prisma as any),
    );
    const current = await pix.get(admin);
    expect(current.pendingPixOrders).toBe(1);
    await pix.save(admin, {
      revision: current.pix!.revision,
      keyType: PixKeyType.EMAIL,
      key: 'nova@example.test',
      receiverName: 'LOJA NOVA',
      receiverCity: 'BELEM',
    });
    const second = (await createOrder()).json().order;
    expect((await payment(first)).json().pix.copyPaste).toContain(
      'original@example.test',
    );
    expect((await payment(second)).json().pix.copyPaste).toContain(
      'nova@example.test',
    );
    const updated = await pix.get(admin);
    await pix.remove(admin, { revision: updated.pix!.revision });
    expect((await createOrder()).statusCode).toBe(409);
    expect((await payment(first)).json().pix.copyPaste).toContain(
      'original@example.test',
    );
  });
  it('libera a loja no rollout autorizado sem assinatura e bloqueia assinatura negada', async () => {
    billingState = {
      allowed: true,
      reason: 'ROLLOUT_ENFORCEMENT_DISABLED',
      subscription: null,
    };
    const url =
      '/api/public/storefronts/' +
      fixture.store.publicSlug +
      '/products?page=1';
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(200);
    billingState = {
      allowed: false,
      reason: 'TRIAL_EXPIRED',
      subscription: null,
    };
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404);
  });
  it('resolve loja e catálogo reais com assinatura vencida no rollout, preservando o bloqueio com enforcement', async () => {
    const previous = process.env.BILLING_ENFORCEMENT_ENABLED;
    try {
      await prisma!.subscription.create({
        data: { tenantId: fixture.tenant.id, status: 'expired' },
      });
      const service = new StorefrontService(
        prisma as any,
        {} as any,
        new BillingEntitlementService(prisma as any),
        storage,
        {} as any,
      );
      process.env.BILLING_ENFORCEMENT_ENABLED = 'false';
      const catalog = await service.listPublicProducts(
        fixture.store.publicSlug,
        { page: 1 },
      );
      expect(catalog.products).toHaveLength(1);
      expect(catalog.products[0].priceCents).toBe(1132);
      const report = await prisma!.$transaction(async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        return storefrontDiagnostic(tx, fixture.store.publicSlug);
      });
      expect(report).toMatchObject({
        found: true,
        productCount: 1,
        publicProductCount: 1,
        catalogComplete: true,
        financialReason: 'SUBSCRIPTION_EXPIRED',
        availability: { available: true },
      });
      process.env.BILLING_ENFORCEMENT_ENABLED = 'true';
      await expect(service.getPublic(fixture.store.publicSlug)).rejects.toThrow(
        'Loja nao encontrada.',
      );
      expect(
        (
          await prisma!.subscription.findFirstOrThrow({
            where: { tenantId: fixture.tenant.id },
          })
        ).status,
      ).toBe('expired');
    } finally {
      if (previous === undefined)
        delete process.env.BILLING_ENFORCEMENT_ENABLED;
      else process.env.BILLING_ENFORCEMENT_ENABLED = previous;
    }
  });
  it('mantém API e diagnóstico coerentes com flags ausentes e navegação sem pedidos', async () => {
    const previousRead = process.env.STOREFRONT_PUBLIC_READ_ENABLED;
    const previousOrdering = process.env.STOREFRONT_ORDERING_ENABLED;
    const previousBilling = process.env.BILLING_ENFORCEMENT_ENABLED;
    const service = new StorefrontService(
      prisma as any,
      {} as any,
      new BillingEntitlementService(prisma as any),
      storage,
      {} as any,
    );
    try {
      process.env.BILLING_ENFORCEMENT_ENABLED = 'false';
      delete process.env.STOREFRONT_PUBLIC_READ_ENABLED;
      delete process.env.STOREFRONT_ORDERING_ENABLED;
      const report = await prisma!.$transaction(async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        return storefrontDiagnostic(tx, fixture.store.publicSlug);
      });
      expect(report).toMatchObject({
        found: true,
        publicReadEnabled: false,
        orderingEnabled: false,
        orderingReady: false,
        availability: { available: false, code: 'DISABLED' },
      });
      await expect(
        service.getPublic(fixture.store.publicSlug),
      ).rejects.toMatchObject({ status: 503 });
      process.env.STOREFRONT_PUBLIC_READ_ENABLED = 'true';
      const catalog = await service.listPublicProducts(
        fixture.store.publicSlug,
        { page: 1 },
      );
      expect(catalog.products).toHaveLength(1);
      expect(catalog.store.orderingEnabled).toBe(false);
      await expect(
        service.createGuestOrder(
          fixture.store.publicSlug,
          undefined,
          {} as any,
          {},
        ),
      ).rejects.toMatchObject({ status: 503 });
    } finally {
      if (previousRead === undefined)
        delete process.env.STOREFRONT_PUBLIC_READ_ENABLED;
      else process.env.STOREFRONT_PUBLIC_READ_ENABLED = previousRead;
      if (previousOrdering === undefined)
        delete process.env.STOREFRONT_ORDERING_ENABLED;
      else process.env.STOREFRONT_ORDERING_ENABLED = previousOrdering;
      if (previousBilling === undefined)
        delete process.env.BILLING_ENFORCEMENT_ENABLED;
      else process.env.BILLING_ENFORCEMENT_ENABLED = previousBilling;
    }
  });
  it('permite anexo administrativo no escopo correto sem confirmar pagamento e bloqueia vendedor', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/public/storefronts/' + fixture.store.publicSlug + '/orders',
      headers: { 'idempotency-key': randomUUID() },
      payload: {
        customerName: 'Cliente',
        customerPhone: '11999990000',
        fulfillmentType: 'pickup',
        paymentMethod: 'cash',
        items: [{ productSlug: 'abacaxi', quantity: 1 }],
      },
    });
    expect(created.statusCode).toBe(201);
    const order = await prisma!.order.findFirstOrThrow({
      where: { publicReference: created.json().order.reference },
    });
    const service = new OrdersService(
      prisma as any,
      new TenantContextService(prisma as any, {} as any),
      sales,
      storage,
      app.get(StorefrontPaymentService),
    );
    await service.attachPaymentReceipt(admin, order.id, {
      buffer: Buffer.from('%PDF-1.4 test'),
      mimetype: 'application/pdf',
    });
    const updated = await prisma!.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { paymentReceipt: true },
    });
    expect(updated.paymentReceipt).not.toBeNull();
    expect(updated.status).toBe('pending');
    expect(await prisma!.sale.count({ where: { orderId: order.id } })).toBe(0);
    const denied = new OrdersService(
      prisma as any,
      {
        resolve: () =>
          Promise.resolve({
            role: Role.Vendedor,
            tenantId: fixture.tenant.id,
            branchId: fixture.branch.id,
          }),
      } as any,
      sales,
      storage,
      app.get(StorefrontPaymentService),
    );
    await expect(
      denied.attachPaymentReceipt(admin, order.id, {
        buffer: Buffer.from('pdf'),
        mimetype: 'application/pdf',
      }),
    ).rejects.toThrow('Somente administrador');
  });
  it('pagina em 12 produtos sem repetição e aplica busca ao total', async () => {
    for (let i = 0; i < 13; i++)
      await createProduct(prisma!, {
        tenant: fixture.tenant,
        branch: fixture.branch,
      });
    const base =
      '/api/public/storefronts/' + fixture.store.publicSlug + '/products';
    const first = (
      await app.inject({ method: 'GET', url: base + '?page=1' })
    ).json();
    const second = (
      await app.inject({ method: 'GET', url: base + '?page=2' })
    ).json();
    expect(first).toMatchObject({
      page: 1,
      pageSize: 12,
      total: 14,
      totalPages: 2,
    });
    expect(first.products).toHaveLength(12);
    expect(second.products).toHaveLength(2);
    expect(
      new Set([...first.products, ...second.products].map((p) => p.slug)).size,
    ).toBe(14);
  });
  it('filtra todo o catálogo por preço e marca normalizada antes de paginar sem vazar outra loja', async () => {
    const brands = [' Nike  Sports ', 'NIKE SPORTS', 'nike sports'];
    for (let i = 0; i < 26; i++) {
      const product = await createProduct(prisma!, {
        tenant: fixture.tenant,
        branch: fixture.branch,
      });
      await prisma!.product.update({
        where: { id: product.id },
        data: {
          brand: brands[i % brands.length],
          name: 'Tênis ' + i,
          salePriceCents: i === 25 ? 5001 : 5000,
        },
      });
    }
    const other = await createTenant(prisma!);
    const otherBranch = await createBranch(prisma!, other);
    const foreign = await createProduct(prisma!, {
      tenant: other,
      branch: otherBranch,
    });
    await prisma!.product.update({
      where: { id: foreign.id },
      data: { brand: 'Segredo Outra Loja', salePriceCents: 1 },
    });
    await prisma!.storefront.create({
      data: {
        tenantId: other.id,
        branchId: otherBranch.id,
        publicSlug: 'other-' + randomUUID(),
        publicName: 'Outra',
        status: StorefrontStatus.active,
        orderingEnabled: true,
        pickupEnabled: true,
      },
    });
    const base =
      '/api/public/storefronts/' + fixture.store.publicSlug + '/products';
    const read = async (query: string) => {
      const response = await app.inject({ method: 'GET', url: base + query });
      expect(response.statusCode).toBe(200);
      return response.json();
    };
    const first = await read(
      '?page=1&brand=NiKe%20%20Sports&maxPriceCents=5000',
    );
    const second = await read('?page=2&brand=nike%20sports&maxPriceCents=5000');
    const third = await read('?page=3&brand=NIKE%20SPORTS&maxPriceCents=5000');
    expect(first).toMatchObject({ total: 25, totalPages: 3, pageSize: 12 });
    expect([
      first.products.length,
      second.products.length,
      third.products.length,
    ]).toEqual([12, 12, 1]);
    expect(
      new Set(
        [...first.products, ...second.products, ...third.products].map(
          (p) => p.slug,
        ),
      ).size,
    ).toBe(25);
    expect(first.brands).toHaveLength(1);
    expect(first.brands[0].value).toBe('nike sports');
    expect(JSON.stringify(first)).not.toContain('Segredo Outra Loja');
    expect(
      (await read('?page=1&maxPriceCents=1132')).products.map((p) => p.slug),
    ).toContain('abacaxi');
    expect((await read('?page=1&brand=unknown')).total).toBe(0);
    expect(
      (await read('?page=1&brand=nike%20sports&maxPriceCents=4999')).total,
    ).toBe(0);
    const search = await read(
      '?page=1&brand=nike%20sports&maxPriceCents=5000&q=' +
        encodeURIComponent('Tênis 24'),
    );
    expect(search.total).toBe(1);
    for (const value of ['-1', '1.5', 'bad', '2147483648'])
      expect(
        (
          await app.inject({
            method: 'GET',
            url: base + '?maxPriceCents=' + value,
          })
        ).statusCode,
      ).toBe(400);
    await prisma!.product.update({
      where: { id: fixture.product.id },
      data: { brand: 'Marca Nova', salePriceCents: 0 },
    });
    expect(
      (await read('?page=1&brand=MARCA%20NOVA&maxPriceCents=0')).products.map(
        (p) => p.slug,
      ),
    ).toContain('abacaxi');
  });
  it('persiste endereço de retirada e apresenta nos detalhes administrativos', async () => {
    const address = {
      postalCode: '68500-000',
      state: 'PA',
      city: 'Maraba',
      neighborhood: 'Centro',
      street: 'Rua A',
      number: '10',
      complement: '',
    };
    const res = await app.inject({
      method: 'POST',
      url: '/api/public/storefronts/' + fixture.store.publicSlug + '/orders',
      headers: { 'idempotency-key': randomUUID() },
      payload: {
        customerName: 'Cliente',
        customerEmail: 'cliente@example.test',
        customerPhone: '11999990000',
        fulfillmentType: 'pickup',
        deliveryAddress: address,
        items: [{ productSlug: 'abacaxi', quantity: 1 }],
      },
    });
    expect(res.statusCode).toBe(201);
    const saved = await prisma!.order.findFirstOrThrow({
      where: { publicReference: res.json().order.reference },
    });
    expect(saved.deliveryAddress).toEqual(address);
    expect(
      (await orders.findOne(admin, saved.id)).order.deliveryAddress,
    ).toEqual(address);
  });
});
