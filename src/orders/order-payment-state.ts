import { OrderStatus, SaleStatus } from '@prisma/client';
export function orderPaymentState(order: {
  status: OrderStatus;
  sale?: { status: SaleStatus } | null;
}) {
  if (
    order.status === OrderStatus.refunded ||
    order.sale?.status === SaleStatus.refunded
  )
    return 'refunded';
  if (order.sale?.status === SaleStatus.canceled) return 'reversal_pending';
  return order.status === OrderStatus.paid ||
    order.sale?.status === SaleStatus.paid
    ? 'paid'
    : 'unpaid';
}
