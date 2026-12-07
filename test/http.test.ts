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

  it('applies a coupon and answers with the order as GET shows it', async () => {
    const { request } = await start();
    await request('POST', '/orders', {
      lines: [
        { sku: 'A', quantity: 2 },
        { sku: 'B', quantity: 1 },
      ],
    });
    const applied = await request('POST', '/orders/ord_1/coupon', { code: 'save10' });
    expect(applied.status).toBe(200);
    expect(applied.body).toMatchObject({
      id: 'ord_1',
      couponCode: 'SAVE10',
      subtotalCents: 2250,
      discountCents: 225,
      taxCents: 164,
      totalCents: 2189,
      total: '$21.89',
    });
    expect(await request('GET', '/orders/ord_1')).toEqual(applied);
  });

  it('shows a new order with no coupon', async () => {
    const { request } = await start();
    const created = await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 1 }] });
    expect(created.body).toMatchObject({ couponCode: null, discountCents: 0 });
  });

  it('answers 400 for a bad coupon and changes nothing', async () => {
    const { request } = await start();
    await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 1 }] });
    const before = await request('GET', '/orders/ord_1');

    const unknown = await request('POST', '/orders/ord_1/coupon', { code: 'NOPE' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toMatch(/unknown coupon/);
    const tooSmall = await request('POST', '/orders/ord_1/coupon', { code: 'FIVEOFF' });
    expect(tooSmall.status).toBe(400);
    expect(tooSmall.body.error).toMatch(/\$20\.00/);
    expect((await request('POST', '/orders/ord_1/coupon')).status).toBe(400);
    expect((await request('POST', '/orders/ord_1/coupon', { code: 10 })).status).toBe(400);
    expect((await request('POST', '/orders/ord_1/coupon', { code: '  ' })).status).toBe(400);
    expect((await request('POST', '/orders/ord_1/coupon', ['SAVE10'])).status).toBe(400);

    expect(await request('GET', '/orders/ord_1')).toEqual(before);
  });

  it('answers 409 for a second coupon or an order that is not pending', async () => {
    const { request } = await start();
    await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 2 }] });
    expect((await request('POST', '/orders/ord_1/coupon', { code: 'FIVEOFF' })).status).toBe(200);
    expect((await request('POST', '/orders/ord_1/coupon', { code: 'SAVE10' })).status).toBe(409);

    await request('POST', '/orders', { lines: [{ sku: 'A', quantity: 1 }] });
    await request('POST', '/orders/ord_2/pay');
    expect((await request('POST', '/orders/ord_2/coupon', { code: 'SAVE10' })).status).toBe(409);
  });

  it('rejects a body that is not JSON', async () => {
    const { port, request } = await start();
    const res = await fetch(`http://127.0.0.1:${port}/orders`, { method: 'POST', body: '{nope' });
    expect(res.status).toBe(400);
    expect(await request('GET', '/health')).toMatchObject({ status: 200 });
  });
});
