import { AsyncLocalStorage } from 'node:async_hooks';
type Reads = WeakMap<object, WeakMap<object, Map<string, Promise<unknown>>>>;
export const productRequestReads = new AsyncLocalStorage<Reads>();
// Reuse only identical data reads within one product request. Authorization
// conditions remain evaluated by the caller; no identity or access decision is cached.
export async function readOnceInProductRequest<T>(
  owner: object,
  user: object,
  key: string,
  work: () => Promise<T>,
): Promise<T> {
  const scope = productRequestReads.getStore();
  if (!scope) return work();
  let users = scope.get(owner);
  if (!users) {
    users = new WeakMap();
    scope.set(owner, users);
  }
  let reads = users.get(user);
  if (!reads) {
    reads = new Map();
    users.set(user, reads);
  }
  const existing = reads.get(key);
  if (existing) return existing as Promise<T>;
  const pending = work();
  reads.set(key, pending);
  try {
    return await pending;
  } catch (error) {
    reads.delete(key);
    throw error;
  }
}
