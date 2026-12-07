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
    async function allProducts(request: Awaited<ReturnType<typeof start>>['request']) {
      return (await request('GET', '/products')).body;
    }

    it('updates every price and answers with the products in request order', async () => {
      const { request } = await start();
      const res = await request('PUT', '/products/prices', [
        { sku: 'C', priceCents: 1500 },
        { sku: 'A', priceCents: 1200 },
      ]);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        products: [
          (await request('GET', '/products/C')).body,
          (await request('GET', '/products/A')).body,
        ],
      });
      expect(res.body.products).toMatchObject([
        { sku: 'C', priceCents: 1500, price: '$15.00' },
        { sku: 'A', priceCents: 1200, price: '$12.00' },
      ]);
    });

    it('leaves orders placed before the change at their old prices', async () => {
      const { request } = await start();
      const placed = await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 2 }] });
      await request('PUT', '/products/prices', [{ sku: 'A', priceCents: 5000 }]);
      const after = await request('GET', `/orders/${String(placed.body.id)}`);
      expect(after.body).toEqual(placed.body);
      expect(after.body).toMatchObject({ subtotalCents: 2000, total: '$21.62' });
    });

    it.each([
      ['an unknown SKU', [{ sku: 'A', priceCents: 1 }, { sku: 'nope', priceCents: 1 }], 404],
      ['a fractional price', [{ sku: 'A', priceCents: 1 }, { sku: 'B', priceCents: 9.99 }], 400],
      ['a negative price', [{ sku: 'A', priceCents: 1 }, { sku: 'B', priceCents: -1 }], 400],
      ['a price that is a string', [{ sku: 'A', priceCents: 1 }, { sku: 'B', priceCents: '1' }], 400],
      ['a missing price', [{ sku: 'A', priceCents: 1 }, { sku: 'B' }], 400],
      ['a missing sku', [{ sku: 'A', priceCents: 1 }, { priceCents: 1 }], 400],
      ['an item that is not an object', [{ sku: 'A', priceCents: 1 }, 'B'], 400],
      ['the same SKU twice', [{ sku: 'A', priceCents: 1 }, { sku: 'A', priceCents: 2 }], 400],
      ['an empty list', [], 400],
      ['an object body', { sku: 'A', priceCents: 1 }, 400],
      ['no body', undefined, 400],
    ])('refuses %s and changes no price', async (_name, body, status) => {
      const { request } = await start();
      const before = await allProducts(request);
      const res = await request('PUT', '/products/prices', body);
      expect(res.status).toBe(status);
      expect(res.body).toHaveProperty('error');
      expect(await allProducts(request)).toEqual(before);
    });
  });
});
