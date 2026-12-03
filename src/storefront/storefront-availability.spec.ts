import { StorefrontStatus, SystemMode } from '@prisma/client';
import { storefrontAvailability } from './storefront-availability';
const store = {
  status: StorefrontStatus.active,
  branch: { isActive: true },
  tenant: { mode: SystemMode.padrao },
};
const legacy = {
  allowed: true,
  reason: 'ROLLOUT_ENFORCEMENT_DISABLED',
  subscription: null,
  redirectTo: '/perfil.html',
};
describe('Shared public availability policy', () => {
  it('permits explicit legacy rollout authorization without a subscription row', () =>
    expect(storefrontAvailability(store, legacy, true).available).toBe(true));
  it.each([
    'NO_SUBSCRIPTION',
    'TRIAL_EXPIRED',
    'PAST_DUE',
    'DEV_WORKSPACE_EXEMPT',
  ])('does not bypass billing for %s', (reason) =>
    expect(
      storefrontAvailability(
        store,
        { ...legacy, reason, allowed: reason === 'DEV_WORKSPACE_EXEMPT' },
        true,
      ).available,
    ).toBe(false),
  );
  it('accepts a valid subscription and blocks expired authorization', () => {
    expect(
      storefrontAvailability(
        store,
        { ...legacy, subscription: {}, reason: 'SUBSCRIPTION_ACTIVE' },
        true,
      ).available,
    ).toBe(true);
    expect(
      storefrontAvailability(
        store,
        { ...legacy, subscription: {}, allowed: false },
        true,
      ).available,
    ).toBe(false);
  });
  it('keeps publication, branch, preview and kill switch restrictions', () => {
    expect(storefrontAvailability(null, legacy, true).available).toBe(false);
    expect(
      storefrontAvailability(
        { ...store, status: StorefrontStatus.paused },
        legacy,
        true,
      ).available,
    ).toBe(false);
    expect(
      storefrontAvailability(
        { ...store, branch: { isActive: false } },
        legacy,
        true,
      ).available,
    ).toBe(false);
    expect(
      storefrontAvailability(
        { ...store, tenant: { mode: SystemMode.visualizacao } },
        legacy,
        true,
      ).available,
    ).toBe(false);
    expect(storefrontAvailability(store, legacy, false).available).toBe(false);
  });
});
