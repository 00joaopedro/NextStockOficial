import fastify from 'fastify';
import {
  publicStorefrontUrl,
  registerStorefrontCanonicalHost,
} from './storefront-url';

describe('Canonical storefront origin', () => {
  const env = process.env.PUBLIC_APP_URL;
  afterEach(() => {
    if (env === undefined) delete process.env.PUBLIC_APP_URL;
    else process.env.PUBLIC_APP_URL = env;
  });
  it('uses only the configured origin and encodes the slug', () => {
    expect(
      publicStorefrontUrl('maximus-4', 'https://www.example.test/path'),
    ).toBe('https://www.example.test/loja/maximus-4');
    expect(publicStorefrontUrl('a/b', 'https://www.example.test')).toBe(
      'https://www.example.test/loja/a%2Fb',
    );
    expect(publicStorefrontUrl('maximus-4', 'https://nextstocks.online')).toBe(
      'https://www.nextstocks.online/loja/maximus-4',
    );
    expect(publicStorefrontUrl('abc', 'javascript:alert(1)')).toBeNull();
    expect(
      publicStorefrontUrl('abc', 'https://user:secret@example.test'),
    ).toBeNull();
  });
  it('redirects public documents on an alias, without changing private/API routes or looping', async () => {
    process.env.PUBLIC_APP_URL = 'https://www.example.test';
    const server = fastify();
    registerStorefrontCanonicalHost(server);
    server.get('/loja/:slug', () => 'store');
    server.get('/api/health', () => ({ status: 'ok' }));
    try {
      const alias = await server.inject({
        url: '/loja/maximus-4?ref=abc',
        headers: { host: 'example.test' },
      });
      expect(alias.statusCode).toBe(308);
      expect(alias.headers.location).toBe(
        'https://www.example.test/loja/maximus-4?ref=abc',
      );
      expect(
        (
          await server.inject({
            url: '/loja/maximus-4',
            headers: { host: 'www.example.test' },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await server.inject({
            url: '/api/health',
            headers: { host: 'example.test' },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await server.inject({
            url: '/loja/maximus-4',
            headers: {
              host: 'attacker.test',
              'x-forwarded-host': 'attacker.test',
            },
          })
        ).headers.location,
      ).toBe('https://www.example.test/loja/maximus-4');
    } finally {
      await server.close();
    }
  });
});
