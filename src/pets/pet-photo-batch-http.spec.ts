import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import { PetsController } from './pets.controller';
import { PetsService } from './pets.service';
import { Request as AppRequest } from '../common/http-types';
describe('batch multipart transport', () => {
  it('accepts three bounded files with stable keys and rejects a fourth before service invocation', async () => {
    const service = {
      addPhotosBatch: jest.fn().mockResolvedValue({ ok: true }),
    };
    const controller = new PetsController(service as unknown as PetsService);
    const app = Fastify();
    await app.register(multipart);
    app.post('/batch', (req) =>
      controller.addPhotosBatch(req as unknown as AppRequest, 'pet', 'branch'),
    );
    async function send(count: number) {
      const form = new FormData();
      for (let i = 0; i < count; i++)
        form.append(
          `key-${i}`,
          new Blob(['photo'], { type: 'image/png' }),
          `photo-${i}.png`,
        );
      const req = new Request('http://localhost/batch', {
        method: 'POST',
        body: form,
      });
      return app.inject({
        method: 'POST',
        url: '/batch',
        headers: { 'content-type': req.headers.get('content-type')! },
        payload: Buffer.from(await req.arrayBuffer()),
      });
    }
    try {
      expect((await send(3)).statusCode).toBe(200);
      expect(service.addPhotosBatch).toHaveBeenCalledTimes(1);
      const files = service.addPhotosBatch.mock.calls[0][2] as Array<{
        key: string;
        file: { buffer: Buffer };
      }>;
      expect(files.map((f) => f.key)).toEqual(['key-0', 'key-1', 'key-2']);
      expect(files.every((f) => f.file.buffer.toString() === 'photo')).toBe(
        true,
      );
      expect((await send(4)).statusCode).toBe(413);
      expect(service.addPhotosBatch).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });
});
