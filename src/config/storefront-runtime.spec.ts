import { validateEnvironment } from './environment';
import { storefrontRuntime } from './storefront-runtime';
import { StorefrontService } from '../storefront/storefront.service';
import { storefrontAvailability } from '../storefront/storefront-availability';

const fixture = {
  NODE_ENV: 'production',
  APP_ENV: 'production',
  DATABASE_URL: 'postgresql://test:test@db.example.test:5432/test',
  SUPABASE_URL: 'https://prodref.supabase.co',
  SUPABASE_PROJECT_REF: 'prodref',
  PRODUCTION_SUPABASE_PROJECT_REF: 'prodref',
  SUPABASE_ANON_KEY: 'a'.repeat(32),
  SUPABASE_SERVICE_ROLE_KEY: 'b'.repeat(32),
  BILLING_CHECKOUT_ENABLED: 'false',
  BILLING_WEBHOOK_ENABLED: 'false',
  BILLING_ENFORCEMENT_ENABLED: 'false',
  AUDIT_HASH_SECRET: 'd'.repeat(32),
  CERT_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  CERT_ENCRYPTION_KEY_VERSION: 'v1',
  CORS_ALLOWED_ORIGINS: 'https://shop.example.test',
  PUBLIC_APP_URL: 'https://shop.example.test',
  SUPABASE_PASSWORD_REDIRECT_URL:
    'https://shop.example.test/reset-password.html',
  AUTH_RATE_LIMIT_HMAC_SECRET: 'r'.repeat(32),
};
const store = {
  status: 'active',
  branch: { isActive: true },
  tenant: { mode: 'padrao' },
} as const;
const allowed = {
  allowed: true,
  reason: 'ROLLOUT_ENFORCEMENT_DISABLED',
  subscription: null,
  redirectTo: '/perfil.html',
};

describe('Storefront flags before and after real environment bootstrap', () => {
  const previous = { ...process.env };
  afterEach(() => {
    process.env = { ...previous };
  });
  it('keeps both flags off when absent, including the standalone diagnostic context', () => {
    delete process.env.STOREFRONT_PUBLIC_READ_ENABLED;
    delete process.env.STOREFRONT_ORDERING_ENABLED;
    const before = storefrontRuntime();
    expect(before).toMatchObject({
      publicReadEnabled: false,
      orderingEnabled: false,
    });
    expect(storefrontAvailability(store, allowed).code).toBe('DISABLED');
    validateEnvironment(fixture);
    expect(storefrontRuntime()).toMatchObject(before);
    expect(storefrontAvailability(store, allowed).code).toBe('DISABLED');
  });
  it('fails a production boot when ordering is enabled without its stable secret', () => {
    expect(() =>
      validateEnvironment({
        ...fixture,
        STOREFRONT_PUBLIC_READ_ENABLED: 'true',
        STOREFRONT_ORDERING_ENABLED: 'true',
      }),
    ).toThrow('STOREFRONT_TOKEN_SECRET');
  });
  it('supports browsing without ordering and validates full activation independently', () => {
    validateEnvironment({
      ...fixture,
      STOREFRONT_PUBLIC_READ_ENABLED: 'true',
      STOREFRONT_ORDERING_ENABLED: 'false',
    });
    expect(storefrontAvailability(store, allowed).available).toBe(true);
    expect(storefrontRuntime().orderingEnabled).toBe(false);
    validateEnvironment({
      ...fixture,
      STOREFRONT_PUBLIC_READ_ENABLED: 'true',
      STOREFRONT_ORDERING_ENABLED: 'true',
      STOREFRONT_TOKEN_SECRET: 's'.repeat(64),
    });
    expect(storefrontRuntime()).toEqual({
      publicReadEnabled: true,
      orderingEnabled: true,
      tokenSecretConfigured: true,
    });
    expect(JSON.stringify(storefrontRuntime())).not.toContain('s'.repeat(64));
  });
  it('returns temporary unavailability before any database lookup when flags are missing', async () => {
    delete process.env.STOREFRONT_PUBLIC_READ_ENABLED;
    const prisma = { storefront: { findUnique: jest.fn() } };
    const service = new StorefrontService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      service.getPublic('maximus-4', 'missing-flags'),
    ).rejects.toMatchObject({ status: 503 });
    expect(prisma.storefront.findUnique).not.toHaveBeenCalled();
  });
  it.each(['TRUE', '1', '', 'false'])(
    'does not treat invalid/disabled %j as enabled',
    (value) => {
      expect(
        storefrontRuntime({ STOREFRONT_PUBLIC_READ_ENABLED: value })
          .publicReadEnabled,
      ).toBe(false);
    },
  );
});
