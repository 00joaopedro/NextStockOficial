import { readFileSync } from 'fs';
import { join } from 'path';
import { runInNewContext } from 'vm';

type Entry = { reference: string; token: string };
type UI = {
  uniqueOrderEntries: (items: unknown) => Entry[];
  createRefreshQueue: (
    work: (isCurrent: () => boolean) => Promise<void>,
    busy: (value: boolean) => void,
  ) => () => Promise<void>;
};
const sandbox = { module: { exports: {} as UI } };
runInNewContext(
  readFileSync(join(__dirname, '../../public/storefront-ui.js'), 'utf8'),
  sandbox,
);
const ui = sandbox.module.exports;

describe('Public order refresh queue (actual browser helper)', () => {
  it('deduplicates stored references, preserves different orders and rejects malformed entries', () => {
    expect(
      ui.uniqueOrderEntries([
        { reference: 'NS1', token: 'latest' },
        { reference: 'NS1', token: 'old' },
        { reference: 'NS2', token: 'second' },
        null,
        { reference: 'NS3' },
      ]),
    ).toEqual([
      { reference: 'NS1', token: 'latest' },
      { reference: 'NS2', token: 'second' },
    ]);
    expect(ui.uniqueOrderEntries({})).toEqual([]);
  });
  it('shares concurrent refreshes, skips the stale result and performs one final update without parallel requests', async () => {
    let release: () => void = () => undefined;
    let calls = 0;
    let active = 0;
    let maxActive = 0;
    const drawn: number[] = [];
    const busy: boolean[] = [];
    const refresh = ui.createRefreshQueue(
      async (isCurrent) => {
        const call = ++calls;
        maxActive = Math.max(maxActive, ++active);
        if (call === 1)
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        if (isCurrent()) drawn.push(call);
        active--;
      },
      (value) => busy.push(value),
    );
    const first = refresh();
    expect(refresh()).toBe(first);
    expect(refresh()).toBe(first);
    release();
    await first;
    expect(calls).toBe(2);
    expect(maxActive).toBe(1);
    expect(drawn).toEqual([2]);
    expect(busy).toEqual([true, false]);
    await refresh();
    expect(drawn).toEqual([2, 3]);
  });
  it('unlocks controls after errors and allows a successful retry', async () => {
    let fail = true;
    const busy: boolean[] = [];
    const refresh = ui.createRefreshQueue(
      async () => {
        if (fail) throw new Error('network');
      },
      (value) => busy.push(value),
    );
    await expect(refresh()).rejects.toThrow('network');
    fail = false;
    await expect(refresh()).resolves.toBeUndefined();
    expect(busy).toEqual([true, false, true, false]);
  });
});
