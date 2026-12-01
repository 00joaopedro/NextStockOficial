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
} from '@prisma/client';
import { randomUUID } from 'crypto';
import { AuditOutboxService } from '../../src/audit/audit-outbox.service';
import { StorefrontPublicController } from '../../src/storefront/storefront.controller';
import { StorefrontService } from '../../src/storefront/storefront.service';
import { StorefrontPaymentService } from '../../src/storefront/storefront-payment.service';
import { PublicRateLimitGuard } from '../../src/security/public-rate-limit.guard';
import {
  createBranch,
  createProduct,
  createTenant,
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
  const previousRead = process.env.STOREFRONT_PUBLIC_READ_ENABLED;
  const previousOrdering = process.env.STOREFRONT_ORDERING_ENABLED;

  beforeAll(() => {
    process.env.STOREFRONT_PUBLIC_READ_ENABLED = 'true';
    process.env.STOREFRONT_ORDERING_ENABLED = 'true';
  });

  beforeEach(async () => {
    const tenant = await createTenant(prisma!);
    const branch = await createBranch(prisma!, tenant);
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
    const listing = await prisma!.storefrontProduct.create({
      data: {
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
      getOrderReceiptUrl: jest
        .fn()
        .mockResolvedValue('https://storage.test/private-receipt'),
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
    };
    const audit = new AuditOutboxService(prisma as any);
    const storefront = new StorefrontService(
      prisma as any,
      {} as any,
      {
        forTenant: () =>
          Promise.resolve({
            allowed: true,
            subscription: { id: 'trial' },
          }),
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
});
