import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AuditOutcome,
  OrderPaymentMethod,
  OrderSource,
  OrderStatus,
  Prisma,
} from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import * as QRCode from 'qrcode';
import { orderPaymentState } from '../orders/order-payment-state';
import { PrismaService } from '../prisma/prisma.service';
import { SupabaseStorageService } from '../storage/supabase-storage.service';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import { StorefrontService } from './storefront.service';

export const RECEIPT_MAX_BYTES = 5 * 1024 * 1024;

@Injectable()
export class StorefrontPaymentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storefront: StorefrontService,
    private readonly storage: SupabaseStorageService,
    private readonly audit: AuditOutboxService,
  ) {}

  async authorize(slug: string, reference: string, token: string) {
    const store = await this.storefront.resolvePublic(slug);
    if (
      !token ||
      token.length > 128 ||
      !/^[A-Za-z0-9_-]{32,128}$/.test(token)
    ) {
      throw new NotFoundException('Pedido não encontrado.');
    }
    const order = await this.prisma.order.findFirst({
      where: {
        tenantId: store.tenantId,
        branchId: store.branchId,
        storefrontId: store.id,
        source: OrderSource.storefront_guest,
        publicReference: reference,
        publicAccessTokenHash: this.storefront.hashSecret(token),
        deletedAt: null,
      },
      include: {
        sale: { select: { status: true } },
        paymentReceipt: { include: { storedFile: true } },
      },
    });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    return order;
  }

  private payable(order: {
    status: OrderStatus;
    sale?: { status: import('@prisma/client').SaleStatus } | null;
    reservationExpiresAt: Date | null;
  }) {
    return (
      orderPaymentState(order) === 'unpaid' &&
      [OrderStatus.pending, OrderStatus.preparing, OrderStatus.delivered].some(
        (status) => status === order.status,
      ) &&
      (order.status === OrderStatus.delivered ||
        !order.reservationExpiresAt ||
        order.reservationExpiresAt.getTime() > Date.now())
    );
  }

  async payment(slug: string, reference: string, token: string) {
    const order = await this.authorize(slug, reference, token);
    const canPay = this.payable(order);
    return {
      reference: order.publicReference,
      method: order.paymentMethod,
      status: order.status,
      paymentStatus: orderPaymentState(order),
      canCancel: canPay && order.status !== OrderStatus.delivered,
      totalCents: order.totalCents,
      expiresAt: order.reservationExpiresAt,
      canPay,
      pix:
        canPay &&
        order.paymentMethod === OrderPaymentMethod.pix &&
        order.pixPayload
          ? {
              copyPaste: order.pixPayload,
              receiverName: order.pixReceiverName,
              qrCode: await QRCode.toDataURL(order.pixPayload, {
                errorCorrectionLevel: 'M',
                width: 320,
                margin: 2,
              }),
            }
          : null,
      receipt: order.paymentReceipt
        ? {
            uploadedAt: order.paymentReceipt.createdAt,
            scanStatus: order.paymentReceipt.storedFile.scanStatus,
          }
        : null,
    };
  }

  async attachReceipt(
    slug: string,
    reference: string,
    token: string,
    file: {
      buffer: Buffer;
      mimetype: string;
      originalname?: string;
      size?: number;
    },
  ) {
    const order = await this.authorize(slug, reference, token);
    if (
      order.paymentMethod !== OrderPaymentMethod.pix ||
      (!this.payable(order) && orderPaymentState(order) !== 'paid')
    ) {
      throw new ConflictException(
        'Este pedido não aceita envio de comprovante.',
      );
    }
    const contentHash = createHash('sha256').update(file.buffer).digest('hex');
    if (order.paymentReceipt) {
      if (order.paymentReceipt.contentHash !== contentHash)
        throw new ConflictException('Este pedido já possui um comprovante.');
      return {
        ok: true,
        receipt: {
          uploadedAt: order.paymentReceipt.createdAt,
          scanStatus: order.paymentReceipt.storedFile.scanStatus,
        },
      };
    }
    const storedFile = await this.storage.uploadOrderReceipt({
      tenantId: order.tenantId,
      branchId: order.branchId,
      orderId: order.id,
      file,
    });
    try {
      const receipt = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM orders WHERE id = ${order.id}::uuid FOR UPDATE`;
        const current = await tx.order.findUniqueOrThrow({
          where: { id: order.id },
          include: { sale: { select: { status: true } } },
        });
        if (!this.payable(current) && orderPaymentState(current) !== 'paid') {
          throw new ConflictException(
            'O pedido foi cancelado ou expirou durante o envio.',
          );
        }
        const receipt = await tx.orderPaymentReceipt.create({
          data: {
            orderId: order.id,
            tenantId: order.tenantId,
            storedFileId: storedFile.id,
            contentHash,
          },
        });
        await this.audit.enqueue(tx, {
          operationId: `storefront:receipt:${randomUUID()}`,
          eventType: 'storefront.receipt_uploaded',
          action: 'upload_receipt',
          outcome: AuditOutcome.SUCCESS,
          tenantId: order.tenantId,
          branchId: order.branchId,
          targetType: 'order',
          targetId: order.id,
        });
        return receipt;
      });
      return {
        ok: true,
        receipt: {
          uploadedAt: receipt.createdAt,
          scanStatus: storedFile.scanStatus,
        },
      };
    } catch (error) {
      // A lost commit acknowledgement must not delete an attached file.
      const attached = await this.prisma.orderPaymentReceipt
        .findUnique({
          where: { storedFileId: storedFile.id },
        })
        .catch(() => undefined);
      if (attached)
        return {
          ok: true,
          receipt: {
            uploadedAt: attached.createdAt,
            scanStatus: storedFile.scanStatus,
          },
        };
      if (attached === null) {
        await this.storage.removeOrderReceiptFile(storedFile.storagePath);
      }
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const winner = await this.authorize(slug, reference, token);
        if (winner.paymentReceipt?.contentHash === contentHash) {
          return {
            ok: true,
            receipt: {
              uploadedAt: winner.paymentReceipt.createdAt,
              scanStatus: winner.paymentReceipt.storedFile.scanStatus,
            },
          };
        }
        throw new ConflictException('Este pedido já possui um comprovante.');
      }
      throw error;
    }
  }

  async receiptUrl(slug: string, reference: string, token: string) {
    const order = await this.authorize(slug, reference, token);
    if (!order.paymentReceipt)
      throw new NotFoundException('Comprovante não encontrado.');
    return {
      url: await this.storage.getOrderReceiptUrl(
        order.paymentReceipt.storedFile,
      ),
    };
  }
}
