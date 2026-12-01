import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { StoredFileScanStatus } from '@prisma/client';
import { SupabaseStorageService } from './supabase-storage.service';

function setup() {
  const from = {
    upload: jest.fn().mockResolvedValue({ error: null }),
    remove: jest.fn().mockResolvedValue({ error: null }),
    createSignedUrl: jest
      .fn()
      .mockResolvedValue({
        data: { signedUrl: 'https://storage.test/signed' },
        error: null,
      }),
  };
  const bucket = jest
    .fn()
    .mockResolvedValue({ data: { public: false }, error: null });
  const supabase: any = {
    admin: {
      storage: { from: jest.fn().mockReturnValue(from), getBucket: bucket },
    },
  };
  const files: any = {
    register: jest
      .fn()
      .mockImplementation(async (input) => ({ id: 'file', ...input })),
    assertDownloadable: jest.fn(),
    touch: jest.fn(),
    markDeleted: jest.fn(),
  };
  const quotas: any = {
    reserve: jest.fn().mockResolvedValue({ id: 'reservation' }),
    confirm: jest.fn(),
    requireReconciliation: jest.fn(),
  };
  const scanner: any = {
    classify: jest.fn().mockResolvedValue(StoredFileScanStatus.PENDING),
  };
  const service = new SupabaseStorageService(
    supabase,
    undefined,
    files,
    quotas,
    scanner,
  );
  jest.spyOn(service as any, 'prepareImage').mockResolvedValue({
    optimized: {
      full: { buffer: Buffer.from('encoded-webp'), mimeType: 'image/webp' },
    },
    reservation: { id: 'reservation' },
  });
  return { service, from, bucket, files, quotas, scanner };
}
const input = {
  tenantId: 'tenant',
  branchId: 'branch',
  orderId: 'order',
  file: {
    buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    mimetype: 'image/png',
  },
};

describe('Private order receipt storage', () => {
  it('reencoda imagem e registra apenas arquivo privado com quota', async () => {
    const { service, files, quotas } = setup();
    const file = await service.uploadOrderReceipt(input);
    expect(file.visibility).toBe('SIGNED_ONLY');
    expect(files.register).toHaveBeenCalledWith(
      expect.objectContaining({
        module: 'order-receipts',
        targetType: 'order',
        targetId: input.orderId,
        scanStatus: 'NOT_REQUIRED',
        mimeType: 'image/webp',
      }),
    );
    expect(quotas.confirm).toHaveBeenCalledWith('reservation');
    expect(file.storagePath).toContain('tenant/branch/order-receipts/order/');
  });

  it('recusa bucket público e arquivo disfarçado antes de enviar bytes', async () => {
    const { service, bucket, from } = setup();
    bucket.mockResolvedValue({ data: { public: true } });
    await expect(service.uploadOrderReceipt(input)).rejects.toThrow(
      ServiceUnavailableException,
    );
    bucket.mockResolvedValue({ data: { public: false } });
    await expect(
      service.uploadOrderReceipt({
        ...input,
        file: { buffer: Buffer.from('<svg/>'), mimetype: 'image/png' },
      }),
    ).rejects.toThrow(BadRequestException);
    expect(from.upload).not.toHaveBeenCalled();
  });

  it('recusa mais de 5 MB e formatos não permitidos', async () => {
    const { service } = setup();
    await expect(
      service.uploadOrderReceipt({
        ...input,
        file: {
          mimetype: 'application/pdf',
          buffer: Buffer.alloc(5 * 1024 * 1024 + 1),
        },
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.uploadOrderReceipt({
        ...input,
        file: { buffer: Buffer.from('<svg/>'), mimetype: 'image/svg+xml' },
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('preserva a situação de verificação e fornece download privado do PDF', async () => {
    const { service, files } = setup();
    const file = await service.uploadOrderReceipt({
      ...input,
      file: {
        buffer: Buffer.from('%PDF-1.4\n%%EOF'),
        mimetype: 'application/pdf',
      },
    });
    expect(files.register).toHaveBeenCalledWith(
      expect.objectContaining({ scanStatus: 'PENDING' }),
    );
    await expect(
      service.getOrderReceiptUrl({ ...file, mimeType: 'application/pdf' }),
    ).resolves.toBe('https://storage.test/signed');
    await expect(
      service.getOrderReceiptUrl({
        ...file,
        scanStatus: StoredFileScanStatus.INFECTED,
      }),
    ).rejects.toThrow(ServiceUnavailableException);
    await expect(
      service.getOrderReceiptUrl({
        ...file,
        scanStatus: StoredFileScanStatus.CLEAN,
      }),
    ).resolves.toBe('https://storage.test/signed');
  });

  it('mantém reserva para reconciliação se upload falhar', async () => {
    const { service, from, quotas } = setup();
    from.upload.mockResolvedValue({ error: { message: 'offline' } });
    await expect(service.uploadOrderReceipt(input)).rejects.toThrow();
    expect(quotas.confirm).not.toHaveBeenCalled();
    expect(quotas.requireReconciliation).toHaveBeenCalled();
  });
});
