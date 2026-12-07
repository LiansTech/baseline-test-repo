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

  it('applies a coupon and answers with the order, shaped like GET /orders/:id', async () => {
    const { request } = await start();
    await request('POST', '/orders', {
      lines: [
        { sku: 'A', quantity: 2 },
        { sku: 'B', quantity: 1 },
      ],
    });
    const fresh = await request('GET', '/orders/ord_1');
    expect(fresh.body).toMatchObject({ couponCode: null, discountCents: 0 });

    const applied = await request('POST', '/orders/ord_1/coupon', { code: 'save10' });
    expect(applied.status).toBe(200);
    expect(applied.body).toMatchObject({
      couponCode: 'SAVE10',
      subtotalCents: 2250,
      discountCents: 225,
      taxCents: 164,
      totalCents: 2189,
      total: '$21.89',
    });
    expect((await request('GET', '/orders/ord_1')).body).toEqual(applied.body);
    expect(Object.keys(applied.body).sort()).toEqual(Object.keys(fresh.body).sort());
  });

  it('refuses coupons it cannot apply', async () => {
    const { request } = await start();
    await request('POST', '/orders', { lines: [{ sku: 'B', quantity: 1 }] });
    const before = (await request('GET', '/orders/ord_1')).body;

    const refused = [undefined, null, [], {}, { code: 10 }, { code: 'NOPE' }, { code: 'FIVEOFF' }];
    for (const body of refused) {
      const res = await request('POST', '/orders/ord_1/coupon', body);
      expect(res.status).toBe(400);
      expect(res.body).toHaveProperty('error');
    }
    expect((await request('GET', '/orders/ord_1')).body).toEqual(before);

    expect((await request('POST', '/orders/ord_1/coupon', { code: 'SAVE10' })).status).toBe(200);
    expect((await request('POST', '/orders/ord_1/coupon', { code: 'SAVE10' })).status).toBe(409);

    await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 3 }] });
    await request('POST', '/orders/ord_2/pay');
    expect((await request('POST', '/orders/ord_2/coupon', { code: 'FIVEOFF' })).status).toBe(409);
    await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 3 }] });
    await request('POST', '/orders/ord_3/cancel');
    expect((await request('POST', '/orders/ord_3/coupon', { code: 'FIVEOFF' })).status).toBe(409);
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
