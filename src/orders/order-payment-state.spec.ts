import { OrderStatus, SaleStatus } from '@prisma/client';
import { orderPaymentState } from './order-payment-state';
describe('Payment independent of fulfillment', () => {
  it.each([
    [OrderStatus.pending, null, 'unpaid'],
    [OrderStatus.delivered, null, 'unpaid'],
    [OrderStatus.delivered, SaleStatus.paid, 'paid'],
    [OrderStatus.paid, null, 'paid'],
    [OrderStatus.canceled, null, 'unpaid'],
    [OrderStatus.delivered, SaleStatus.canceled, 'reversal_pending'],
    [OrderStatus.delivered, SaleStatus.refunded, 'refunded'],
  ])('%s and sale %s => %s', (status, sale, expected) => {
    expect(
      orderPaymentState({ status, sale: sale ? { status: sale } : null }),
    ).toBe(expected);
  });
});
