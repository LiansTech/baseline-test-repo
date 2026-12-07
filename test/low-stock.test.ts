import { afterEach, describe, expect, it } from 'vitest';
import type { Seed } from '../src/app.ts';
import { startApp } from './helpers.ts';

// Listed out of order, so that neither sort key is satisfied by insertion order.
const SEED: Seed = {
  products: [
    { sku: 'SIX', name: 'Six', priceCents: 100, active: true },
    { sku: 'FIVE', name: 'Five', priceCents: 100, active: true },
    { sku: 'TIE-B', name: 'Tie B', priceCents: 100, active: true },
    { sku: 'TIE-A', name: 'Tie A', priceCents: 100, active: true },
    { sku: 'NONE', name: 'Never stocked', priceCents: 100, active: true },
    { sku: 'OLD', name: 'Discontinued', priceCents: 100, active: false },
  ],
  stock: [
    { sku: 'SIX', onHand: 6 },
    { sku: 'FIVE', onHand: 5 },
    { sku: 'TIE-B', onHand: 2 },
    { sku: 'TIE-A', onHand: 2 },
    { sku: 'OLD', onHand: 1 },
  ],
};

const NONE = { sku: 'NONE', name: 'Never stocked', available: 0 };
const TIE_A = { sku: 'TIE-A', name: 'Tie A', available: 2 };
const TIE_B = { sku: 'TIE-B', name: 'Tie B', available: 2 };
const FIVE = { sku: 'FIVE', name: 'Five', available: 5 };
const SIX = { sku: 'SIX', name: 'Six', available: 6 };

let running: Awaited<ReturnType<typeof startApp>> | undefined;

async function start() {
  running = await startApp({ seed: structuredClone(SEED) });
  return running;
}

afterEach(async () => {
  await running?.close();
  running = undefined;
});

describe('GET /inventory/low-stock', () => {
  it('defaults to 5, scarcest first, ties by SKU, active products only', async () => {
    const { request } = await start();
    expect(await request('GET', '/inventory/low-stock')).toEqual({
      status: 200,
      body: [NONE, TIE_A, TIE_B, FIVE],
    });
  });

  it('takes a custom threshold, inclusive', async () => {
    const { request } = await start();
    const at = async (n: number) =>
      (await request('GET', `/inventory/low-stock?threshold=${n}`)).body;
    expect(await at(0)).toEqual([NONE]);
    expect(await at(2)).toEqual([NONE, TIE_A, TIE_B]);
    expect(await at(6)).toEqual([NONE, TIE_A, TIE_B, FIVE, SIX]);
  });

  it('counts reserved units as unavailable', async () => {
    const { app, request } = await start();
    app.inventory.reserve('SIX', 6);
    expect((await request('GET', '/inventory/low-stock?threshold=0')).body).toEqual([
      NONE,
      { ...SIX, available: 0 },
    ]);
  });

  it.each(['', '%20', 'abc', '1.5', '-1', '1e3', '0x10'])(
    'answers 400 for threshold "%s"',
    async (threshold) => {
      const { request } = await start();
      const { status } = await request('GET', `/inventory/low-stock?threshold=${threshold}`);
      expect(status).toBe(400);
    },
  );
});
