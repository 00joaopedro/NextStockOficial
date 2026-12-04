// Absent flags are off, both before and after validateEnvironment runs.
// Keep the safe default identical in the API, maintenance commands and tests.
export const STOREFRONT_FLAG_DEFAULT = 'false';
export function storefrontRuntime(env: NodeJS.ProcessEnv = process.env) {
  return {
    publicReadEnabled: env.STOREFRONT_PUBLIC_READ_ENABLED === 'true',
    orderingEnabled: env.STOREFRONT_ORDERING_ENABLED === 'true',
    tokenSecretConfigured: (env.STOREFRONT_TOKEN_SECRET || '').length >= 32,
  };
}
