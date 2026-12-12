import { AsyncLocalStorage } from 'node:async_hooks';

export type ProductTrace = {
  started: number;
  stages: Record<string, number>;
  finished?: boolean;
};
export const productTrace = new AsyncLocalStorage<ProductTrace>();
export async function measureProductStage<T>(
  name: string,
  work: () => Promise<T>,
): Promise<T> {
  const trace = productTrace.getStore();
  if (!trace) return work();
  const started = performance.now();
  try {
    return await work();
  } finally {
    if (!trace.finished)
      trace.stages[name] =
        (trace.stages[name] || 0) + performance.now() - started;
  }
}
export function productDiagnosticAllowed(
  user:
    | {
        email?: string | null;
        tenantId?: string | null;
        primaryTenantId?: string | null;
      }
    | undefined,
) {
  return (
    process.env.PRODUCT_DIAGNOSTICS_ENABLED === 'true' &&
    Boolean(process.env.PRODUCT_DIAGNOSTIC_TENANT_ID) &&
    user?.email?.toLowerCase() === '0oficialbills@gmail.com' &&
    (user.tenantId ?? user.primaryTenantId) ===
      process.env.PRODUCT_DIAGNOSTIC_TENANT_ID
  );
}
