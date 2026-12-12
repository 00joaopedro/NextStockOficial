import {
  readOnceInProductRequest,
  productRequestReads,
} from './product-request-reads';
describe('product-request read reuse', () => {
  const owner = {},
    user = {};
  it('shares identical reads within one request, never across requests or users/keys', async () => {
    const work = jest.fn().mockResolvedValue({ active: true });
    await productRequestReads.run(new WeakMap(), async () => {
      await Promise.all([
        readOnceInProductRequest(owner, user, 'branch-a', work),
        readOnceInProductRequest(owner, user, 'branch-a', work),
      ]);
      expect(work).toHaveBeenCalledTimes(1);
      await readOnceInProductRequest(owner, {}, 'branch-a', work);
      await readOnceInProductRequest(owner, user, 'branch-b', work);
    });
    await productRequestReads.run(new WeakMap(), () =>
      readOnceInProductRequest(owner, user, 'branch-a', work),
    );
    expect(work).toHaveBeenCalledTimes(4);
  });
  it('does not cache failed reads or memoize outside a product request', async () => {
    const work = jest
      .fn()
      .mockRejectedValueOnce(new Error('retry'))
      .mockResolvedValue('ok');
    await productRequestReads.run(new WeakMap(), async () => {
      await expect(
        readOnceInProductRequest(owner, user, 'key', work),
      ).rejects.toThrow('retry');
      await expect(
        readOnceInProductRequest(owner, user, 'key', work),
      ).resolves.toBe('ok');
    });
    await readOnceInProductRequest(owner, user, 'key', work);
    expect(work).toHaveBeenCalledTimes(3);
  });
  it('isolates concurrent HTTP request scopes', async () => {
    const work = jest.fn().mockResolvedValue('live');
    await Promise.all(
      [1, 2].map(() =>
        productRequestReads.run(new WeakMap(), () =>
          readOnceInProductRequest(owner, user, 'key', work),
        ),
      ),
    );
    expect(work).toHaveBeenCalledTimes(2);
  });
});

describe('Fastify product read scope', () => {
  it('propagates through async handlers without sharing concurrent requests', async () => {
    const { default: Fastify } = await import('fastify');
    const app = Fastify();
    const owner = {},
      user = {};
    let count = 0;
    app.addHook('onRequest', (_req, _reply, done) => {
      productRequestReads.run(new WeakMap(), done);
    });
    app.get('/api/products', async () => {
      const work = jest.fn(() => Promise.resolve(++count));
      const first = await readOnceInProductRequest(owner, user, 'branch', work);
      await Promise.resolve();
      const second = await readOnceInProductRequest(
        owner,
        user,
        'branch',
        work,
      );
      return { first, second, reads: work.mock.calls.length };
    });
    try {
      const responses = await Promise.all([
        app.inject('/api/products'),
        app.inject('/api/products'),
      ]);
      const a = responses[0].json<{
          first: number;
          second: number;
          reads: number;
        }>(),
        b = responses[1].json<{
          first: number;
          second: number;
          reads: number;
        }>();
      expect(a.first).toBe(a.second);
      expect(b.first).toBe(b.second);
      expect(a.first).not.toBe(b.first);
      expect(a.reads).toBe(1);
      expect(b.reads).toBe(1);
    } finally {
      await app.close();
    }
  });
});
