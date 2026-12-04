import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  OrderPaymentMethod,
  OrderSource,
  OrderStatus,
  StoredFileScanStatus,
} from '@prisma/client';
import { createHash } from 'crypto';
import { StorefrontPaymentService } from './storefront-payment.service';

function setup() {
  const file = {
    id: 'file-a',
    storagePath: 'tenant-a/branch-a/order-receipts/order-a/file.webp',
    scanStatus: StoredFileScanStatus.NOT_REQUIRED,
  };
  const order: any = {
    id: 'order-a',
    tenantId: 'tenant-a',
    branchId: 'branch-a',
    storefrontId: 'store-a',
    publicReference: 'NS-AAAA',
    source: OrderSource.storefront_guest,
    status: OrderStatus.pending,
    paymentMethod: OrderPaymentMethod.pix,
    pixPayload: '000201TEST',
    pixReceiverName: 'LOJA',
    totalCents: 1000,
    reservationExpiresAt: new Date(Date.now() + 86400000),
    paymentReceipt: null,
  };
  const prisma: any = {
    order: {
      findFirst: jest.fn().mockResolvedValue(order),
      findUniqueOrThrow: jest.fn().mockResolvedValue(order),
    },
    orderPaymentReceipt: {
      create: jest.fn().mockResolvedValue({ createdAt: new Date() }),
      findUnique: jest.fn().mockResolvedValue(null),
    },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(async (callback) => callback(prisma)),
  };
  const storefront: any = {
    resolvePublic: jest.fn().mockResolvedValue({
      id: 'store-a',
      tenantId: 'tenant-a',
      branchId: 'branch-a',
    }),
    hashSecret: jest.fn().mockReturnValue('hash-a'),
  };
  const storage: any = {
    uploadOrderReceipt: jest.fn().mockResolvedValue(file),
    removeOrderReceiptFile: jest.fn(),
    getOrderReceiptUrl: jest
      .fn()
      .mockResolvedValue('https://storage.test/private'),
  };
  const audit: any = { enqueue: jest.fn() };
  const service = new StorefrontPaymentService(
    prisma,
    storefront,
    storage,
    audit,
  );
  return { service, prisma, storefront, storage, audit, order, file };
}
const token = 'a'.repeat(43);
const receiptFile = {
  buffer: Buffer.from('image-content'),
  mimetype: 'image/png',
};

describe('Public order payments', () => {
  it('anexa por administrador em pedido dinheiro sem confirmar pagamento e audita o responsável', async () => {
    const { service, order, audit, prisma } = setup();
    order.paymentMethod = OrderPaymentMethod.cash;
    await service.attachAuthorizedReceipt(order, receiptFile, 'admin-id');
    expect(order.status).toBe(OrderStatus.pending);
    expect(audit.enqueue).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        actorProfileId: 'admin-id',
        eventType: 'orders.admin_receipt_uploaded',
      }),
    );
  });
  it('exige token do próprio pedido e escopo da loja', async () => {
    const { service, prisma } = setup();
    await service.authorize('loja', 'NS-AAAA', token);
    expect(prisma.order.findFirst.mock.calls[0][0].where).toMatchObject({
      tenantId: 'tenant-a',
      branchId: 'branch-a',
      storefrontId: 'store-a',
      publicReference: 'NS-AAAA',
      publicAccessTokenHash: 'hash-a',
      source: 'storefront_guest',
    });
    prisma.order.findFirst.mockResolvedValue(null);
    await expect(service.payment('loja', 'NS-OTHER', token)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('gera o QR do snapshot e não gera cobrança para pedido cancelado ou expirado', async () => {
    const { service, order } = setup();
    const data = await service.payment('loja', order.publicReference, token);
    expect(data.pix?.copyPaste).toBe(order.pixPayload);
    expect(data.pix?.qrCode).toMatch(/^data:image\/png;base64,/);
    order.status = OrderStatus.canceled;
    expect(
      (await service.payment('loja', order.publicReference, token)).pix,
    ).toBeNull();
    order.status = OrderStatus.pending;
    order.reservationExpiresAt = new Date(0);
    expect(
      (await service.payment('loja', order.publicReference, token)).canPay,
    ).toBe(false);
  });

  it('repete o mesmo comprovante sem upload adicional e sem marcar pagamento', async () => {
    const { service, order, storage, prisma, file } = setup();
    order.paymentReceipt = {
      contentHash: createHash('sha256')
        .update(receiptFile.buffer)
        .digest('hex'),
      createdAt: new Date(),
      storedFile: file,
    };
    await service.attachReceipt(
      'loja',
      order.publicReference,
      token,
      receiptFile,
    );
    expect(storage.uploadOrderReceipt).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(order.status).toBe('pending');
    await expect(
      service.attachReceipt('loja', order.publicReference, token, {
        ...receiptFile,
        buffer: Buffer.from('different'),
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('anexa e audita sem alterar a situação financeira', async () => {
    const { service, order, prisma, audit } = setup();
    await service.attachReceipt(
      'loja',
      order.publicReference,
      token,
      receiptFile,
    );
    expect(prisma.orderPaymentReceipt.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orderId: order.id,
        tenantId: order.tenantId,
      }),
    });
    expect(audit.enqueue).toHaveBeenCalled();
    expect(order.status).toBe('pending');
  });

  it('não exclui arquivo vinculado quando perde a confirmação do commit', async () => {
    const { service, order, prisma, storage } = setup();
    prisma.$transaction.mockRejectedValue(new Error('connection lost'));
    prisma.orderPaymentReceipt.findUnique.mockResolvedValue({
      createdAt: new Date(),
    });
    await expect(
      service.attachReceipt('loja', order.publicReference, token, receiptFile),
    ).resolves.toMatchObject({ ok: true });
    expect(storage.removeOrderReceiptFile).not.toHaveBeenCalled();
  });

  it('remove upload não vinculado se o pedido foi cancelado durante o envio', async () => {
    const { service, order, prisma, storage } = setup();
    prisma.order.findUniqueOrThrow.mockResolvedValue({
      ...order,
      status: OrderStatus.canceled,
    });
    await expect(
      service.attachReceipt('loja', order.publicReference, token, receiptFile),
    ).rejects.toThrow(ConflictException);
    expect(storage.removeOrderReceiptFile).toHaveBeenCalled();
  });

  it('dinheiro dispensa QR e comprovante Pix', async () => {
    const { service, order, storage } = setup();
    order.paymentMethod = OrderPaymentMethod.cash;
    expect(
      (await service.payment('loja', order.publicReference, token)).pix,
    ).toBeNull();
    await expect(
      service.attachReceipt('loja', order.publicReference, token, receiptFile),
    ).rejects.toThrow(ConflictException);
    expect(storage.uploadOrderReceipt).not.toHaveBeenCalled();
  });
});
