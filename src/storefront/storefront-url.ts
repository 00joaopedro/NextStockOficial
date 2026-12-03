import type { FastifyInstance } from 'fastify';

function publicOrigin(appUrl = process.env.PUBLIC_APP_URL): string | null {
  if (!appUrl) return null;
  try {
    const url = new URL(appUrl);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return null;
    if (process.env.NODE_ENV === 'production' && url.protocol !== 'https:')
      return null;
    // Both names belong to this application; the live Railway custom domain
    // is www. Prevent an older PUBLIC_APP_URL apex value from generating broken links.
    if (url.hostname === 'nextstocks.online')
      url.hostname = 'www.nextstocks.online';
    return url.origin;
  } catch {
    return null;
  }
}

export function publicStorefrontUrl(
  slug: string,
  appUrl?: string,
): string | null {
  const origin = publicOrigin(appUrl);
  return origin ? `${origin}/loja/${encodeURIComponent(slug)}` : null;
}

// Only public store documents are redirected. API, OAuth and private pages keep
// their original origin; the destination never comes from a request header.
export function registerStorefrontCanonicalHost(server: FastifyInstance) {
  server.addHook('onRequest', async (request, reply) => {
    if (
      !['GET', 'HEAD'].includes(request.method) ||
      !/^\/loja\/[^/?#]+(?:[/?#]|$)/.test(request.url)
    )
      return;
    const origin = publicOrigin();
    if (
      !origin ||
      request.hostname.toLowerCase() === new URL(origin).hostname.toLowerCase()
    )
      return;
    return reply.code(308).redirect(new URL(request.url, origin).href);
  });
}
