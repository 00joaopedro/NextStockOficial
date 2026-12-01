import { StorefrontPublicController } from './storefront.controller';
import { RECEIPT_MAX_BYTES } from './storefront-payment.service';

describe('Receipt upload authorization', () => {
  it('nega o token antes de ler qualquer parte do arquivo', async () => {
    const payments: any = {
      authorize: jest.fn().mockRejectedValue(new Error('denied')),
    };
    const controller = new StorefrontPublicController({} as any, payments);
    const request: any = { file: jest.fn() };
    await expect(
      controller.uploadReceipt(request, 'loja', 'NS-AAAA', 'wrong'),
    ).rejects.toThrow('denied');
    expect(request.file).not.toHaveBeenCalled();
  });

  it('limita o parser a um arquivo de 5 MB e repassa somente o comprovante', async () => {
    const payments: any = { authorize: jest.fn(), attachReceipt: jest.fn() };
    const controller = new StorefrontPublicController({} as any, payments);
    const buffer = Buffer.from('receipt');
    const file = jest
      .fn()
      .mockResolvedValue({
        fieldname: 'file',
        mimetype: 'image/png',
        filename: 'receipt.png',
        toBuffer: async () => buffer,
      });
    await controller.uploadReceipt({ file } as any, 'loja', 'NS-AAAA', 'token');
    expect(file).toHaveBeenCalledWith({
      limits: { files: 1, fileSize: RECEIPT_MAX_BYTES },
    });
    expect(payments.attachReceipt).toHaveBeenCalledWith(
      'loja',
      'NS-AAAA',
      'token',
      {
        buffer,
        size: buffer.length,
        mimetype: 'image/png',
        originalname: 'receipt.png',
      },
    );
  });
});
