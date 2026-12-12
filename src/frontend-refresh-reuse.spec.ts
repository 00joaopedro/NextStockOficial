import { readFileSync } from 'fs';
import { join } from 'path';
import { runInNewContext } from 'vm';
const script = readFileSync(
  join(__dirname, '../public/dist/session-state.js'),
  'utf8',
);
function browser() {
  let now = 100000;
  let failedRead = false;
  let failedMutation = false;
  let failRefresh = false;
  const raw = jest.fn((url: string, init?: { method?: string }) => {
    if (url === '/api/auth/session/refresh')
      return Promise.resolve(
        new Response(null, { status: failRefresh ? 503 : 200 }),
      );
    if (failedRead && init?.method !== 'POST') {
      failedRead = false;
      return Promise.resolve(new Response(null, { status: 401 }));
    }
    return Promise.resolve(
      new Response(null, { status: failedMutation ? 401 : 200 }),
    );
  });
  const storage = {
    getItem: () => null,
    removeItem: () => undefined,
    key: () => null,
    length: 0,
  };
  const window = {
    fetch: raw,
    location: {
      origin: 'http://localhost',
      pathname: '/cadastro.html',
      search: '',
      href: '',
    },
    dispatchEvent: jest.fn(),
    setTimeout,
    clearTimeout,
  };
  runInNewContext(script, {
    window,
    sessionStorage: storage,
    localStorage: storage,
    URL,
    URLSearchParams,
    Request,
    Response,
    AbortController,
    Date: { now: () => now },
    performance,
    CustomEvent: class {
      constructor(
        public type: string,
        public detail: unknown,
      ) {}
    },
    document: { documentElement: { dataset: {} } },
  });
  return {
    window,
    raw,
    advance: () => {
      now += 31000;
    },
    read401: () => {
      failedRead = true;
    },
    mutation401: () => {
      failedMutation = true;
    },
    refreshFails: () => {
      failRefresh = true;
    },
  };
}
describe('short-lived renewal reuse', () => {
  it('shares successful refresh across product and image mutations, then expires', async () => {
    const b = browser();
    for (let i = 0; i < 4; i++)
      await b.window.fetch('/api/products', { method: 'POST' });
    expect(
      b.raw.mock.calls.filter(([url]) => url === '/api/auth/session/refresh'),
    ).toHaveLength(1);
    b.advance();
    await b.window.fetch('/api/products', { method: 'POST' });
    expect(
      b.raw.mock.calls.filter(([url]) => url === '/api/auth/session/refresh'),
    ).toHaveLength(2);
  });
  it('keeps per-mutation renewal for unrelated business flows', async () => {
    const b = browser();
    await b.window.fetch('/api/sales', { method: 'POST' });
    await b.window.fetch('/api/sales', { method: 'POST' });
    expect(
      b.raw.mock.calls.filter(([url]) => url === '/api/auth/session/refresh'),
    ).toHaveLength(2);
  });
  it('forces renewal after a read 401 even while a successful refresh is recent', async () => {
    const b = browser();
    await b.window.fetch('/api/products', { method: 'POST' });
    b.read401();
    await b.window.fetch('/api/products');
    expect(
      b.raw.mock.calls.filter(([url]) => url === '/api/auth/session/refresh'),
    ).toHaveLength(2);
  });
  it('never replays a mutation rejected by the backend', async () => {
    const b = browser();
    await b.window.fetch('/api/products', { method: 'POST' });
    b.mutation401();
    const response = await b.window.fetch('/api/products', { method: 'POST' });
    expect(response.status).toBe(401);
    expect(
      b.raw.mock.calls.filter(([url]) => url === '/api/products'),
    ).toHaveLength(2);
  });
  it('does not reuse failed refreshes and invalidates reuse at logout', async () => {
    const b = browser();
    await b.window.fetch('/api/products', { method: 'POST' });
    await b.window.fetch('/api/auth/logout', { method: 'POST' });
    b.refreshFails();
    await b.window.fetch('/api/products', { method: 'POST' });
    await b.window.fetch('/api/products', { method: 'POST' });
    expect(
      b.raw.mock.calls.filter(([url]) => url === '/api/auth/session/refresh'),
    ).toHaveLength(3);
  });
});
