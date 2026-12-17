import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const publicFile = (file: string) =>
  readFileSync(join(__dirname, '../public', file), 'utf8');

describe('owner plan access navigation', () => {
  it.each([
    [true, true, true],
    [true, false, false],
    [false, true, false],
  ])('filters the shared sidebar (%s, %s)', (dev, permission, visible) => {
    const source = publicFile('dist/sidebar.js');
    const definitions = source.slice(
      source.indexOf('const SYSTEM_CONTEXT_ENDPOINT'),
      source.indexOf('function injectSidebarStyles'),
    );
    const contextDefinition = source.slice(
      source.indexOf('function isSystemMode('),
      source.indexOf('function getRuntimeFallbackContext'),
    );
    const menu = source.slice(
      source.indexOf('function getMenuByTenantType('),
      source.indexOf('function escapeHtml('),
    );
    const ctx = {
      window: {},
      input: {
        systemMode: 'PRODUCTION',
        tenantType: 'STANDARD',
        isDevSuperAdmin: dev,
        canManagePlanAccess: permission,
      },
      visible: false,
    };
    runInNewContext(
      definitions +
        contextDefinition +
        menu +
        "\nvisible = getMenuByContext(normalizeContext(input)).some(item => item.href === 'acesso.html');",
      ctx,
    );
    expect(ctx.visible).toBe(visible);
  });

  it.each([true, false])(
    'filters the separate Dev navigation (%s)',
    async (permission) => {
      const source = publicFile('Js/csp-extracted/dev-inline1.js');
      const pages = source.slice(
        source.indexOf('const PUBLIC_PAGES'),
        source.indexOf('const els'),
      );
      const load = source.slice(
        source.indexOf('async function loadDevMode('),
        source.indexOf(
          '    async function',
          source.indexOf('async function loadDevMode(') + 1,
        ),
      );
      const renderPages = jest.fn();
      const ctx = {
        renderPages,
        document: { body: { classList: { remove: jest.fn() } } },
        requestJson: jest
          .fn()
          .mockResolvedValue({ canManagePlanAccess: permission }),
        recordDevPageView: jest.fn(),
        loadDevOverview: jest.fn(),
        loadUsersUsage: jest.fn(),
      };
      await (runInNewContext(
        pages + load + '\nloadDevMode();',
        ctx,
      ) as Promise<void>);
      const entries = renderPages.mock.calls[0][0] as Array<{ href: string }>;
      expect(entries.some((page) => page.href === 'acesso.html')).toBe(
        permission,
      );
    },
  );
});
