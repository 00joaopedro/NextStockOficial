import { Role } from '@prisma/client';
import { OrdersService } from './orders.service';

describe('Administrator receipt authorization', () => {
  function setup(role: Role = Role.Admin, found = true) {
    const order = { id: 'order', tenantId: 'tenant-a', branchId: 'branch-a' };
    const prisma = {
      order: { findFirst: jest.fn().mockResolvedValue(found ? order : null) },
    };
    const payment = {
      attachAuthorizedReceipt: jest.fn().mockResolvedValue({ ok: true }),
    };
    const context = {
      resolve: jest
        .fn()
        .mockResolvedValue({
          role,
          userId: 'admin',
          tenantId: 'tenant-a',
          branchId: 'branch-a',
        }),
    };
    const service = new OrdersService(
      prisma as never,
      context as never,
      {} as never,
      {} as never,
      payment as never,
    );
    return { service, prisma, payment, order };
  }
  const file = { buffer: Buffer.from('test'), mimetype: 'application/pdf' };
  it('rejects seller before looking up or uploading the file', async () => {
    const { service, prisma, payment } = setup(Role.Vendedor);
    await expect(
      service.attachPaymentReceipt({} as never, 'order', file),
    ).rejects.toThrow('Somente administrador');
    expect(prisma.order.findFirst).not.toHaveBeenCalled();
    expect(payment.attachAuthorizedReceipt).not.toHaveBeenCalled();
  });
  it('requires the order in the authorized tenant and branch', async () => {
    const { service, prisma, payment } = setup(Role.Admin, false);
    await expect(
      service.attachPaymentReceipt({} as never, 'foreign', file),
    ).rejects.toThrow('Pedido não encontrado');
    expect(prisma.order.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'foreign',
          tenantId: 'tenant-a',
          branchId: 'branch-a',
          deletedAt: null,
        },
      }),
    );
    expect(payment.attachAuthorizedReceipt).not.toHaveBeenCalled();
  });
  it('delegates only the scoped order and authenticated actor to the shared upload', async () => {
    const { service, payment, order } = setup();
    await service.attachPaymentReceipt({} as never, 'order', file);
    expect(payment.attachAuthorizedReceipt).toHaveBeenCalledWith(
      order,
      file,
      'admin',
    );
  });
});
