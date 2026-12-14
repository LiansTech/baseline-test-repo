import { describe, expect, it } from 'vitest';
import { createApp, DEFAULT_TAX_RATE_BASIS_POINTS, DEMO_SEED } from '../src/app.ts';
import { TEST_SEED } from './helpers.ts';

const oneA = { lines: [{ sku: 'A', quantity: 1 }] };

describe('createApp', () => {
  it('starts empty and not listening without options', () => {
    const app = createApp();
    expect(app.catalog.list({ includeInactive: true })).toEqual([]);
    expect(app.inventory.levels()).toEqual([]);
    expect(app.server.listening).toBe(false);
  });

  it('charges the default 8.1% tax', () => {
    expect(DEFAULT_TAX_RATE_BASIS_POINTS).toBe(810);
    const app = createApp({ seed: structuredClone(TEST_SEED) });
    expect(app.orders.create(oneA)).toMatchObject({
      subtotalCents: 1000,
      taxCents: 81,
      totalCents: 1081,
    });
  });

  it('applies taxRateBasisPoints, including 0', () => {
    const high = createApp({ seed: structuredClone(TEST_SEED), taxRateBasisPoints: 2000 });
    expect(high.orders.create(oneA)).toMatchObject({ taxCents: 200, totalCents: 1200 });
    const none = createApp({ seed: structuredClone(TEST_SEED), taxRateBasisPoints: 0 });
    expect(none.orders.create(oneA)).toMatchObject({ taxCents: 0, totalCents: 1000 });
  });

  it('copies the seed instead of keeping it', () => {
    const seed = structuredClone(TEST_SEED);
    const before = structuredClone(seed);
    const app = createApp({ seed });
    app.catalog.setPrice('A', 1234);
    app.orders.create({ lines: [{ sku: 'A', quantity: 2 }] });
    expect(seed).toEqual(before);
  });
});

describe('DEMO_SEED', () => {
  it('loads into an app', () => {
    expect(() => createApp({ seed: structuredClone(DEMO_SEED) })).not.toThrow();
  });

  it('has one stock row per product and unique SKUs', () => {
    const productSkus = DEMO_SEED.products.map((p) => p.sku);
    const stockSkus = DEMO_SEED.stock.map((s) => s.sku);
    expect(new Set(productSkus).size).toBe(productSkus.length);
    expect(new Set(stockSkus).size).toBe(stockSkus.length);
    for (const sku of stockSkus) expect(productSkus).toContain(sku);
    for (const sku of productSkus) expect(stockSkus).toContain(sku);
  });

  it('sells CAP-01, MUG-01, STK-01, TEE-01 and not PIN-01', () => {
    const app = createApp({ seed: structuredClone(DEMO_SEED) });
    expect(app.catalog.list().map((p) => p.sku).sort()).toEqual([
      'CAP-01',
      'MUG-01',
      'STK-01',
      'TEE-01',
    ]);
    expect(app.catalog.get('PIN-01').active).toBe(false);
  });
});
