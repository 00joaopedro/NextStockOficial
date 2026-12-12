import { readFileSync } from 'fs';
import { join } from 'path';
import { runInNewContext } from 'vm';
import Fastify from 'fastify';
const source = readFileSync(
  join(__dirname, '../public/Js/csp-extracted/cadastro-inline1.js'),
  'utf8',
);
const helper = source.slice(
  source.indexOf('    async function apiFetch('),
  source.indexOf('    function isSuperAdminUser'),
);
describe('product helper against real Fastify parsing', () => {
  it('supports bodyless GET/DELETE, JSON PATCH and records failed deletions', async () => {
    const app = Fastify();
    app.get('/api/products/p', () => ({ product: { id: 'p' } }));
    app.delete('/api/products/p/images/a', () => ({ ok: true }));
    app.patch('/api/products/p', (req) => ({ body: req.body }));
    app.delete('/api/products/p/images/denied', (_req, reply) =>
      reply.code(403).send({ code: 'DENIED', message: 'denied' }),
    );
    await app.ready();
    const captures: Record<string, string>[] = [];
    const fetchMock = jest.fn(
      async (
        url: string,
        options: {
          method?: string;
          headers: Record<string, string>;
          body?: string;
        },
      ) => {
        captures.push(options.headers);
        const r = await app.inject({
          method: (options.method as 'GET' | 'DELETE' | 'PATCH') || 'GET',
          url,
          headers: options.headers,
          payload: options.body,
        });
        return new Response(r.body, { status: r.statusCode });
      },
    );
    const ctx = {
      lerSelectedBranch: () => ({ id: 'branch' }),
      selectedBranch: { id: 'branch' },
      FormData,
      fetch: fetchMock,
      performance,
      diagnosticButton: { hidden: false },
      diagnosticOperation: null,
      diagnosticEntries: [],
      isSuperAdminUser: () => false,
      usuarioSuperAdmin: false,
      obterMensagemErro: (_r: unknown, d: { message: string }) => d.message,
    };
    runInNewContext(helper + '\nthis.request = apiFetch;', ctx);
    const request = (
      ctx as typeof ctx & {
        request: (url: string, options?: object) => Promise<unknown>;
      }
    ).request;
    try {
      await expect(request('/products/p')).resolves.toHaveProperty('product');
      await expect(
        request('/products/p/images/a', { method: 'DELETE' }),
      ).resolves.toHaveProperty('ok', true);
      expect(captures[0]['Content-Type']).toBeUndefined();
      expect(captures[1]['Content-Type']).toBeUndefined();
      await expect(
        request('/products/p', {
          method: 'PATCH',
          body: JSON.stringify({ descricao: 'new' }),
        }),
      ).resolves.toHaveProperty('body.descricao', 'new');
      expect(captures[2]['Content-Type']).toBe('application/json');
      await expect(
        request('/products/p/images/denied', { method: 'DELETE' }),
      ).rejects.toThrow('denied');
      expect(JSON.stringify(ctx.diagnosticEntries)).toContain('DENIED');
      expect(JSON.stringify(ctx.diagnosticEntries)).toContain('delete');
    } finally {
      await app.close();
    }
  });
});
