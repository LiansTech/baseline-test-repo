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

  it('reports stock at or below 5 by default, lowest first', async () => {
    const { request } = await start();
    await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 5 }] });
    expect(await request('GET', '/inventory/low-stock')).toEqual({
      status: 200,
      body: [
        { sku: 'C', name: 'Cherry', available: 0 },
        { sku: 'B', name: 'Banana', available: 3 },
        { sku: 'A', name: 'Apple', available: 5 },
      ],
    });
  });

  it('takes a custom low-stock threshold, including 0', async () => {
    const { request } = await start();
    expect((await request('GET', '/inventory/low-stock?threshold=0')).body).toEqual([
      { sku: 'C', name: 'Cherry', available: 0 },
    ]);
    expect((await request('GET', '/inventory/low-stock?threshold=10')).body).toMatchObject([
      { sku: 'C' },
      { sku: 'B' },
      { sku: 'A' },
    ]);
  });

  it('breaks low-stock ties by SKU and counts a missing stock row as 0', async () => {
    const product = { priceCents: 100, active: true };
    running = await startApp({
      seed: {
        products: [
          { ...product, sku: 'Z', name: 'Zucchini' },
          { ...product, sku: 'M', name: 'Mango' },
          { ...product, sku: 'D', name: 'Date' },
        ],
        stock: [{ sku: 'Z', onHand: 0 }],
      },
    });
    expect((await running.request('GET', '/inventory/low-stock')).body).toEqual([
      { sku: 'D', name: 'Date', available: 0 },
      { sku: 'M', name: 'Mango', available: 0 },
      { sku: 'Z', name: 'Zucchini', available: 0 },
    ]);
  });

  it.each(['', '-1', '1.5', 'abc', '1e3', '%205'])(
    'rejects the low-stock threshold "%s"',
    async (threshold) => {
      const { request } = await start();
      const { status } = await request('GET', `/inventory/low-stock?threshold=${threshold}`);
      expect(status).toBe(400);
    },
  );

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
});
