import { afterEach, describe, expect, it } from 'vitest';
import { Catalog } from '../src/catalog.ts';
import { NotFoundError, ValidationError } from '../src/errors.ts';
import { startApp } from './helpers.ts';

let running: Awaited<ReturnType<typeof startApp>> | undefined;

async function start() {
  running = await startApp();
  return running;
}

afterEach(async () => {
  await running?.close();
  running = undefined;
});

const SEED_PRICES = { A: 1000, B: 250, C: 1999, OLD: 500 };

function prices(catalog: Catalog) {
  return Object.fromEntries(
    catalog.list({ includeInactive: true }).map((p) => [p.sku, p.priceCents]),
  );
}

describe('Catalog.setPrices', () => {
  const products = () =>
    new Catalog([
      { sku: 'A', name: 'Apple', priceCents: 1000, active: true },
      { sku: 'B', name: 'Banana', priceCents: 250, active: true },
    ]);

  it('changes every price and returns copies in input order', () => {
    const catalog = products();
    const updated = catalog.setPrices([
      { sku: 'B', priceCents: 300 },
      { sku: 'A', priceCents: 0 },
    ]);
    expect(updated.map((p) => [p.sku, p.priceCents])).toEqual([
      ['B', 300],
      ['A', 0],
    ]);
    updated[0]!.priceCents = 1;
    expect(prices(catalog)).toEqual({ A: 0, B: 300 });
  });

  it.each([
    ['not a list', { sku: 'A', priceCents: 1 }],
    ['an empty list', []],
    ['a fractional price', [{ sku: 'A', priceCents: 1.5 }]],
    ['a negative price', [{ sku: 'A', priceCents: -1 }]],
    ['a string price', [{ sku: 'A', priceCents: '100' }]],
    ['a missing sku', [{ priceCents: 100 }]],
    ['an entry that is not an object', [null]],
    [
      'the same SKU twice',
      [
        { sku: 'A', priceCents: 1 },
        { sku: 'A', priceCents: 2 },
      ],
    ],
  ])('rejects %s and changes nothing', (_label, body) => {
    const catalog = products();
    expect(() => catalog.setPrices(body)).toThrow(ValidationError);
    expect(prices(catalog)).toEqual({ A: 1000, B: 250 });
  });

  it('rejects an unknown SKU and changes nothing', () => {
    const catalog = products();
    expect(() =>
      catalog.setPrices([
        { sku: 'A', priceCents: 1 },
        { sku: 'Z', priceCents: 2 },
      ]),
    ).toThrow(NotFoundError);
    expect(prices(catalog)).toEqual({ A: 1000, B: 250 });
  });
});

describe('PUT /products/prices', () => {
  it('updates every price and answers with the products in request order', async () => {
    const { app, request } = await start();
    const res = await request('PUT', '/products/prices', [
      { sku: 'C', priceCents: 2100 },
      { sku: 'A', priceCents: 1200 },
      { sku: 'OLD', priceCents: 450 },
    ]);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      products: [
        { sku: 'C', name: 'Cherry', priceCents: 2100, active: true, price: '$21.00', available: 0 },
        { sku: 'A', name: 'Apple', priceCents: 1200, active: true, price: '$12.00', available: 10 },
        {
          sku: 'OLD',
          name: 'Discontinued',
          priceCents: 450,
          active: false,
          price: '$4.50',
          available: 5,
        },
      ],
    });
    expect(prices(app.catalog)).toEqual({ ...SEED_PRICES, C: 2100, A: 1200, OLD: 450 });
    expect((await request('GET', '/products/A')).body).toEqual(
      (res.body.products as unknown[])[1],
    );
  });

  it('answers 404 for an unknown SKU and changes no price', async () => {
    const { app, request } = await start();
    const res = await request('PUT', '/products/prices', [
      { sku: 'A', priceCents: 1200 },
      { sku: 'NOPE', priceCents: 100 },
    ]);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'product NOPE not found' });
    expect(prices(app.catalog)).toEqual(SEED_PRICES);
  });

  it.each([
    ['a body that is not a list', { sku: 'A', priceCents: 1200 }],
    ['no body', undefined],
    ['an empty list', []],
    ['a fractional price', [{ sku: 'A', priceCents: 1200 }, { sku: 'B', priceCents: 2.5 }]],
    ['a negative price', [{ sku: 'A', priceCents: 1200 }, { sku: 'B', priceCents: -1 }]],
    ['a price as a string', [{ sku: 'A', priceCents: '1200' }]],
    ['a missing price', [{ sku: 'A' }]],
    [
      'the same SKU twice',
      [
        { sku: 'A', priceCents: 1200 },
        { sku: 'A', priceCents: 1300 },
      ],
    ],
    [
      'a bad price alongside an unknown SKU',
      [
        { sku: 'NOPE', priceCents: 100 },
        { sku: 'A', priceCents: -1 },
      ],
    ],
  ])('answers 400 for %s and changes no price', async (_label, body) => {
    const { app, request } = await start();
    const res = await request('PUT', '/products/prices', body);
    expect(res.status).toBe(400);
    expect(prices(app.catalog)).toEqual(SEED_PRICES);
  });

  it('leaves orders placed before the change at their old prices and totals', async () => {
    const { request } = await start();
    const placed = await request('POST', '/orders', {
      lines: [
        { sku: 'A', quantity: 2 },
        { sku: 'B', quantity: 1 },
      ],
    });
    expect(placed.status).toBe(201);

    const res = await request('PUT', '/products/prices', [
      { sku: 'A', priceCents: 5000 },
      { sku: 'B', priceCents: 0 },
    ]);
    expect(res.status).toBe(200);

    const after = await request('GET', `/orders/${String(placed.body.id)}`);
    expect(after.body).toEqual(placed.body);
    expect(after.body.lines).toMatchObject([
      { sku: 'A', unitCents: 1000 },
      { sku: 'B', unitCents: 250 },
    ]);

    const next = await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 1 }] });
    expect(next.body.lines).toMatchObject([{ sku: 'A', unitCents: 5000 }]);
  });
});
