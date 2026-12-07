import { afterEach, describe, expect, it } from 'vitest';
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

describe('HTTP API', () => {
  it('answers the health check', async () => {
    const { request } = await start();
    expect(await request('GET', '/health')).toEqual({ status: 200, body: { ok: true } });
  });

  it('lists active products with price and availability', async () => {
    const { request } = await start();
    const { status, body } = await request('GET', '/products');
    expect(status).toBe(200);
    expect(body).toEqual([
      { sku: 'A', name: 'Apple', priceCents: 1000, active: true, price: '$10.00', available: 10 },
      { sku: 'B', name: 'Banana', priceCents: 250, active: true, price: '$2.50', available: 3 },
      { sku: 'C', name: 'Cherry', priceCents: 1999, active: true, price: '$19.99', available: 0 },
    ]);
  });

  it('returns one product, or 404', async () => {
    const { request } = await start();
    expect((await request('GET', '/products/B')).body).toMatchObject({ sku: 'B', available: 3 });
    expect((await request('GET', '/products/nope')).status).toBe(404);
  });

  it('places, reads, pays and cancels an order', async () => {
    const { request } = await start();
    const created = await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 2 }] });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ id: 'ord_1', status: 'pending', total: '$21.62' });

    expect((await request('GET', '/orders/ord_1')).body).toMatchObject({ status: 'pending' });
    expect((await request('POST', '/orders/ord_1/pay')).body).toMatchObject({ status: 'paid' });
    expect((await request('POST', '/orders/ord_1/cancel')).body).toMatchObject({
      status: 'cancelled',
    });
  });

  it('maps errors to status codes', async () => {
    const { request } = await start();
    expect((await request('POST', '/orders', { lines: [{ sku: 'C', quantity: 1 }] })).status).toBe(
      409,
    );
    expect((await request('POST', '/orders', { lines: [] })).status).toBe(400);
    expect((await request('GET', '/nowhere')).status).toBe(404);
    expect((await request('DELETE', '/health')).status).toBe(405);
  });

  it('rejects a body that is not JSON', async () => {
    const { port, request } = await start();
    const res = await fetch(`http://127.0.0.1:${port}/orders`, { method: 'POST', body: '{nope' });
    expect(res.status).toBe(400);
    expect(await request('GET', '/health')).toMatchObject({ status: 200 });
  });

  describe('PUT /products/prices', () => {
    const allProducts = async (request: Awaited<ReturnType<typeof start>>['request']) =>
      Promise.all(['A', 'B', 'C', 'OLD'].map(async (sku) => (await request('GET', `/products/${sku}`)).body));

    it('updates every price and answers with the products in request order', async () => {
      const { request } = await start();
      const res = await request('PUT', '/products/prices', [
        { sku: 'C', priceCents: 2100 },
        { sku: 'A', priceCents: 1200 },
      ]);
      expect(res.status).toBe(200);
      const expected = [
        { sku: 'C', name: 'Cherry', priceCents: 2100, active: true, price: '$21.00', available: 0 },
        { sku: 'A', name: 'Apple', priceCents: 1200, active: true, price: '$12.00', available: 10 },
      ];
      expect(res.body).toEqual({ products: expected });
      expect((await request('GET', '/products/C')).body).toEqual(expected[0]);
      expect((await request('GET', '/products/A')).body).toEqual(expected[1]);
      expect((await request('GET', '/products/B')).body).toMatchObject({ priceCents: 250 });
    });

    it('leaves orders placed before the change at their old prices and totals', async () => {
      const { request } = await start();
      const placed = await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 2 }] });
      expect(placed.status).toBe(201);

      const changed = await request('PUT', '/products/prices', [{ sku: 'A', priceCents: 5000 }]);
      expect(changed.status).toBe(200);

      const after = await request('GET', '/orders/ord_1');
      expect(after.body).toEqual(placed.body);
      expect(after.body).toMatchObject({ lines: [{ sku: 'A', unitCents: 1000, lineCents: 2000 }] });
    });

    it.each([
      ['an unknown SKU', [{ sku: 'A', priceCents: 1 }, { sku: 'nope', priceCents: 1 }], 404],
      ['a negative price', [{ sku: 'A', priceCents: 1 }, { sku: 'B', priceCents: -1 }], 400],
      ['a fractional price', [{ sku: 'A', priceCents: 1 }, { sku: 'B', priceCents: 2.5 }], 400],
      ['a price that is a string', [{ sku: 'A', priceCents: 1 }, { sku: 'B', priceCents: '3' }], 400],
      ['a missing price', [{ sku: 'A', priceCents: 1 }, { sku: 'B' }], 400],
      ['the same SKU twice', [{ sku: 'A', priceCents: 1 }, { sku: 'A', priceCents: 2 }], 400],
      ['an empty list', [], 400],
      ['a body that is not a list', { sku: 'A', priceCents: 1 }, 400],
      ['no body at all', undefined, 400],
    ])('refuses %s and changes no price', async (_label, body, status) => {
      const { request } = await start();
      const before = await allProducts(request);
      const res = await request('PUT', '/products/prices', body);
      expect(res.status).toBe(status);
      expect(res.body).toEqual({ error: expect.any(String) });
      expect(await allProducts(request)).toEqual(before);
    });
  });
});
