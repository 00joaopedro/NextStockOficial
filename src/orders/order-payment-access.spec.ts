import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { OrdersService } from './orders.service';
import { OrdersController } from './orders.controller';
function setup(role: Role = Role.Admin) {
  const prisma: any = {
    order: {
      findFirst: jest
        .fn()
        .mockResolvedValue({
          id: 'a',
          items: [],
          status: 'delivered',
          sale: { status: 'paid' },
        }),
    },
    orderPaymentReceipt: {
      findFirst: jest
        .fn()
        .mockResolvedValue({
          storedFile: { branchId: 'branch-a', scanStatus: 'NOT_REQUIRED' },
        }),
    },
  };
  const context: any = {
    resolve: jest
      .fn()
      .mockResolvedValue({ tenantId: 'tenant-a', branchId: 'branch-a', role }),
  };
  const sales: any = { createFromOrder: jest.fn() };
  const storage: any = {
    getOrderReceiptUrl: jest
      .fn()
      .mockResolvedValue('https://private.example/signed'),
  };
  return {
    prisma,
    sales,
    storage,
    service: new OrdersService(prisma, context, sales, storage),
  };
}
describe('Private receipts and payment confirmation', () => {
  it('requires Admin on confirmation endpoint', () => {
    expect(
      Reflect.getMetadata('roles', OrdersController.prototype.confirmPayment),
    ).toEqual([Role.Admin]);
  });
  it('rejects seller even with an old Admin claim', async () => {
    const { service, sales } = setup(Role.Vendedor);
    await expect(
      service.confirmPayment({ role: Role.Admin } as any, 'a'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(sales.createFromOrder).not.toHaveBeenCalled();
  });
  it('scopes order and receipt before generating a signed URL', async () => {
    const { service, prisma, storage } = setup();
    await service.paymentReceipt({} as any, 'a');
    expect(prisma.order.findFirst.mock.calls[0][0].where).toMatchObject({
      id: 'a',
      tenantId: 'tenant-a',
      branchId: 'branch-a',
    });
    expect(prisma.orderPaymentReceipt.findFirst.mock.calls[0][0].where).toEqual(
      { orderId: 'a', tenantId: 'tenant-a' },
    );
    prisma.order.findFirst.mockResolvedValue(null);
    await expect(service.paymentReceipt({} as any, 'b')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(storage.getOrderReceiptUrl).toHaveBeenCalledTimes(1);
  });
  it('rejects a receipt from another branch', async () => {
    const { service, prisma, storage } = setup();
    prisma.orderPaymentReceipt.findFirst.mockResolvedValue({
      storedFile: { branchId: 'other' },
    });
    await expect(service.paymentReceipt({} as any, 'a')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(storage.getOrderReceiptUrl).not.toHaveBeenCalled();
  });
});
